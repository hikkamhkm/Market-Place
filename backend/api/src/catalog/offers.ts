import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { notify } from '../admin/access.js';
import { recordAdminAudit } from '../admin/controls.js';
import { currentActor, requireRole } from '../identity/identity.js';
import { HttpError } from '../http.js';
import { uuid } from './catalog.js';
import { encodeBanner } from './storefront.js';

const kinds = z.enum(['percent', 'fixed', 'bogo', 'delivery']);
const proposal = z.strictObject({
  locationId: uuid, productId: uuid, previousId: uuid.optional(),
  title: z.string().trim().min(3).max(100), kind: kinds,
  amount: z.number().int().min(0).max(10_000_000).default(0),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,32}$/).optional(),
  minimumMinor: z.number().int().min(0).max(1_000_000_000).default(0),
  quantityLimit: z.number().int().min(1).max(1_000_000),
  customerLimit: z.number().int().min(1).max(1_000_000),
  startsAt: z.iso.datetime({ offset: true }), endsAt: z.iso.datetime({ offset: true }),
  draft: z.boolean().default(false),
  banner: z.string().min(1).max(2800000).optional(),
}).refine(v => v.customerLimit <= v.quantityLimit && Date.parse(v.startsAt) < Date.parse(v.endsAt));

const decision = z.strictObject({
  action: z.enum(['approve', 'reject', 'changes', 'suspend']),
  reason: z.string().trim().min(1).max(500),
  featured: z.boolean().default(false),
});

interface Offer {
  id: string; location_id: string; product_id: string; submitted_by: string;
  title: string; kind: z.infer<typeof kinds>; amount: number; code: string | null;
  original_minor: number; low_minor: number; minimum_minor: number;
  quantity_limit: number; customer_limit: number; starts_at: Date; ends_at: Date;
  status: string; created_at: Date; featured: number;
}

function conflict(message: string): never {
  throw new HttpError(409, 'OFFER_CONFLICT', message);
}

function unitPrice(o: Pick<Offer, 'original_minor' | 'kind' | 'amount'>) {
  const price = o.original_minor;
  switch (o.kind) {
    case 'percent': return price - Math.round(price * o.amount / 100);
    case 'fixed': return price - o.amount;
    case 'bogo': return price / 2;
    case 'delivery': return price;
  }
}

function describe(o: Offer) {
  const label = {
    percent: o.amount + '% off', fixed: 'LKR ' + (o.amount / 100).toFixed(2) + ' off per unit',
    bogo: 'Buy one, get one free · order in pairs', delivery: 'Free delivery',
  }[o.kind];
  return [label, o.minimum_minor ? 'Min. basket LKR ' + (o.minimum_minor / 100).toFixed(2) : '',
    o.code ? 'Code ' + o.code + ' · one use' : '', 'Limit ' + o.customer_limit + ' units per customer']
    .filter(Boolean).join(' · ');
}

// An intervening price change also invalidates the campaign if the vendor later restores the old price.
function unchanged(db: Knex) {
  return db('inventory_events as e').select('e.id')
    .whereRaw('e.location_id = o.location_id AND e.product_id = o.product_id')
    .whereRaw('e.created_at >= o.created_at AND e.price_minor <> o.original_minor');
}

function listed(db: Knex) {
  return db('offers as o').join('locations as l', 'l.id', 'o.location_id')
    .join('products as p', 'p.id', 'o.product_id')
    .join('location_products as s', function () {
      this.on('s.location_id', 'o.location_id').andOn('s.product_id', 'o.product_id');
    });
}

function active(db: Knex, now: Date) {
  return listed(db).where({ 'o.status': 'approved', 'l.active': true, 's.active': true, 's.review_blocked': false })
    .where('o.starts_at', '<=', now).where('o.ends_at', '>', now)
    .whereRaw('s.price_minor = o.original_minor').whereNotExists(unchanged(db));
}

function usage(db: Knex) {
  return db('offer_redemptions as r').join('orders as ord', 'ord.id', 'r.order_id')
    .whereNotIn('ord.status', ['cancelled', 'returned']).groupBy('r.offer_id')
    .select('r.offer_id').sum({ used: 'r.quantity', saved: 'r.discount_minor' }).count({ orders: '*' });
}

// Claim the campaign and enqueue opt-in notices in the same transaction.
export async function announceDeals(db:Knex) {
  const ready = await active(db,new Date()).whereNull('o.announced_at')
    .leftJoin(usage(db).as('u'),'u.offer_id','o.id')
    .whereRaw('LEAST(s.on_hand-s.reserved,o.quantity_limit-COALESCE(u.used,0)) >= IF(o.kind = ?,2,1)', ['bogo'])
    .select('o.id').limit(100);
  for(const {id} of ready) await db.transaction(async tx=>{
    const row=await active(tx,new Date()).where('o.id',id).whereNull('o.announced_at')
      .forUpdate().first('o.location_id','o.title','l.name');
    if (!row) return;
    await tx('offers').where({id}).update({announced_at:new Date()});
    const recipients=await tx('favourite_shops as f').join('customer_preferences as c','c.customer_id','f.customer_id')
      .where({'f.location_id':row.location_id,'c.marketing':true}).pluck('c.customer_id');
    for (const user of recipients) await notify(tx,user,row.name+' · '+row.title+' is available now.');
  });
}

type Line = {productId: string; quantity: number; priceMinor: number};
type Redemption = {offer_id: string; quantity: number; discount_minor: number};

// Checkout holds the customer and location_products rows through redemption insertion.
// READ COMMITTED ensures a waiting buyer sees the previous buyer's committed usage.
export async function applyOffers(db: Knex, locationId: string, customerId: string,
  items: Line[], originalFeeMinor: number, code?: string) {
  const originalMinor = items.reduce((sum, i) => sum + i.priceMinor * i.quantity, 0);
  const offers = await active(db, new Date()).where('o.location_id', locationId)
    .whereIn('o.product_id', items.map(i => i.productId)).orderBy('o.id').select<Offer[]>('o.*');
  const redemptions: Redemption[] = [];
  let feeMinor = originalFeeMinor;
  let matched = false;
  if (offers.length) {
    const totals = await usage(db).whereIn('r.offer_id', offers.map(o => o.id))
      .select<{offer_id:string;used:string;mine:string}[]>(
        db.raw('SUM(IF(ord.customer_id = ?,r.quantity,0)) AS mine', [customerId]));
    for (const offer of offers) {
      const line = items.find(i => i.productId === offer.product_id);
      if (!line || offer.original_minor !== line.priceMinor || originalMinor < offer.minimum_minor ||
        (offer.code && offer.code !== code)) continue;
      const used = totals.find(row => row.offer_id === offer.id);
      if (Number(used?.used ?? 0) + line.quantity > offer.quantity_limit ||
          Number(used?.mine ?? 0) + line.quantity > offer.customer_limit ||
          (offer.code && Number(used?.mine) > 0)) continue;
      // Order items store a single integer unit price. Sell BOGO bundles as complete pairs.
      if (offer.kind === 'bogo' && line.quantity % 2) continue;
      const price = unitPrice(offer);
      const saving = offer.kind === 'delivery' ? feeMinor : (line.priceMinor - price) * line.quantity;
      if (!saving) continue;
      if (offer.kind === 'delivery') feeMinor = 0;
      line.priceMinor = price;
      redemptions.push({offer_id: offer.id, quantity: line.quantity, discount_minor: saving});
      if (offer.code) matched = true;
    }
  }
  if (code && !matched) conflict('This code is invalid, expired, already used or unavailable for this basket.');
  const discountMinor = redemptions.reduce((sum, r) => sum + r.discount_minor, 0);
  return { feeMinor, redemptions, breakdown: {originalMinor, originalFeeMinor, discountMinor, ...(code && {code})} };
}

async function priceFloor(db: Knex, key: {location_id: string; product_id: string}, current: number) {
  const since = new Date(Date.now() - 30 * 86400000);
  const events = db('inventory_events').where(key);
  const prior = await events.clone().where('created_at', '<', since).orderBy('created_at', 'desc').first();
  const recent = await events.clone().where('created_at', '>=', since).min('price_minor as low').first();
  const baseline = await db('offer_price_baselines').where(key).first();
  return Math.min(current, Number(recent?.low ?? current), prior?.price_minor ?? baseline?.price_minor ?? current);
}

async function submit(db: Knex, userId: string, input: z.infer<typeof proposal>) {
  const key = {location_id: input.locationId, product_id: input.productId};
  const member = await db('location_memberships as m').join('locations as l','l.id','m.location_id')
    .where({'m.user_id': userId, 'm.location_id': input.locationId, 'm.can_inventory': true,
      'l.kind': 'shop', 'l.active': true}).forShare().first();
  if (!member) throw new HttpError(404, 'SHOP_NOT_FOUND', 'Shop not found.');
  const stock = await db('location_products').where(key).where({active: true, review_blocked: false}).forUpdate().first();
  if (!stock) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Active product not found.');
  const price = stock.price_minor;
  const {kind, amount} = input;
  const final = unitPrice({kind, amount, original_minor: price});
  if (final <= 0 || (kind !== 'delivery' && final >= price) ||
    (kind === 'bogo' && (input.customerLimit < 2 || price % 2)) ||
    (['delivery','bogo'].includes(kind) && amount !== 0)) {
    conflict('Check discount, price and limits. BOGO requires at least two units and a price divisible by two.');
  }
  if (Date.parse(input.endsAt) <= Date.now()) conflict('Choose a future end time.');
  if (input.previousId) {
    const previous = await db('offers').where(key).where({id: input.previousId}).forUpdate().first();
    if (!previous || previous.status === 'replaced') conflict('This offer is unavailable or already revised.');
    if (input.draft && previous.status !== 'draft') conflict('Submit changes for a new review.');
    await db('offers').where({id: previous.id}).update({status: 'replaced'});
  }
  const id = randomUUID();
  await db('offers').insert({
    id, ...key, submitted_by: userId, previous_id: input.previousId ?? null,
    title: input.title, kind, amount, code: input.code ?? null,
    original_minor: price, low_minor: await priceFloor(db,key,price), minimum_minor: input.minimumMinor,
    quantity_limit: input.quantityLimit, customer_limit: input.customerLimit,
    starts_at: new Date(input.startsAt), ends_at: new Date(input.endsAt),
    status: input.draft ? 'draft' : 'pending',
  });
  return id;
}

async function review(db: Knex, userId: string, id: string, input: z.infer<typeof decision>) {
  const requested = await db<Offer>('offers').where({id}).first();
  if (!requested) throw new HttpError(404, 'OFFER_NOT_FOUND', 'Offer not found.');
  // Serialize overlapping approvals (including the same coupon on different products).
  const location = await db('locations').where({id: requested.location_id}).forUpdate().first();
  const key = {location_id: requested.location_id, product_id: requested.product_id};
  const stock = await db('location_products').where(key).forUpdate().first();
  const offer = await db<Offer>('offers').where({id}).forUpdate().first();
  if (!offer || offer.status !== (input.action === 'suspend' ? 'approved' : 'pending')) {
    conflict('Refresh the list. This offer has changed.');
  }
  const {action,reason} = input;
  if (action === 'approve') {
    if (!location.active || !stock?.active || stock.review_blocked || offer.ends_at.getTime() <= Date.now()) {
      conflict('Check shop and product availability and the offer end time.');
    }
    const changed = await db('offers as o').where('o.id', id).whereExists(unchanged(db)).first();
    if (offer.original_minor !== stock.price_minor || changed) conflict('The price changed. Request a revision.');
    if (offer.original_minor > offer.low_minor && offer.kind !== 'delivery') {
      conflict('The advertised price exceeds the 30-day low. Restore the low price and resubmit.');
    }
    const other = await db('offers').where({location_id: offer.location_id, status: 'approved'})
      .where('starts_at', '<', offer.ends_at).where('ends_at', '>', offer.starts_at)
      .where(function () {
        this.where('product_id', offer.product_id);
        if (offer.code) this.orWhere('code', offer.code);
        if (offer.kind === 'delivery') this.orWhere('kind','delivery');
      }).forUpdate().first();
    if (other) conflict('Overlapping offers for this product, coupon or delivery are not allowed.');
  }
  const status = {approve:'approved', reject:'rejected', changes:'changes', suspend:'suspended'}[action];
  const featured = action === 'approve' && input.featured;
  await db('offers').where({id}).update({status, reason, featured});
  await recordAdminAudit(db,userId,{action:'offer_' + status,entityType:'offer',entityId:id,reason,
    details:{...key,featured,previousStatus:offer.status}});
  await notify(db,offer.submitted_by,'Offer “' + offer.title + '” · ' + status + ' — ' + reason);
}

export function offerRoutes(db: Knex, signedIn: RequestHandler) {
  const router = Router();
  router.get('/offers/:id/banner',async(req,res)=>{
    const row=await active(db,new Date()).where('o.id',uuid.parse(req.params.id))
      .join('offer_banners as b','b.offer_id','o.id').first('b.image');
    if (!row) throw new HttpError(404,'NO_BANNER','No active banner.');
    res.set('Cache-Control','private, no-store').type('webp').send(row.image);
  });
  for (const path of ['/admin/offers/:id/banner','/shop/offers/:id/banner']) router.get(path,signedIn,async(req,res)=>{
    const actor=currentActor(res);
    const admin=req.path.startsWith('/admin/');
    requireRole(actor,admin?'admin':'shop');
    const q=listed(db).where('o.id',uuid.parse(req.params.id)).join('offer_banners as b','o.id','b.offer_id');
    if(admin) q.whereNot('o.status','draft');
    else q.join('location_memberships as m','m.location_id','l.id')
      .where({'m.user_id':actor.id,'m.can_inventory':true,'l.active':true});
    const row=await q.first('b.image');
    if(!row)throw new HttpError(404,'NO_BANNER','No banner available.');
    res.set('Cache-Control','private, no-store').type('webp').send(row.image);
  });
  router.get('/offers', async (req,res) => {
    const {locationId} = z.object({locationId: uuid.optional()}).parse(req.query);
    const query = active(db,new Date()).leftJoin(usage(db).as('u'),'u.offer_id','o.id')
      .whereRaw('LEAST(s.on_hand - s.reserved, o.quantity_limit - COALESCE(u.used,0)) >= IF(o.kind = ?,2,1)', ['bogo'])
      .orderBy('o.featured','desc').orderBy('o.ends_at').orderBy('o.id');
    if (locationId) query.where('o.location_id', locationId);
    const rows = await query.leftJoin('offer_banners as b','b.offer_id','o.id')
      .select<(Offer & {shop:string;product:string;banner?:string})[]>('o.*','l.name as shop','p.name as product','b.offer_id as banner');
    res.json({offers: rows.map(o => ({
      id:o.id, locationId:o.location_id, productId:o.product_id, title:o.title,
        ...(o.banner && {bannerUrl:'/api/v1/offers/'+o.id+'/banner'}),
      shopName:o.shop, productName:o.product, endsAt:o.ends_at, priceMinor:unitPrice(o),
      originalMinor:o.original_minor, ...(o.code && {code:o.code}), description:describe(o),
      kind:o.kind, minimumMinor:o.minimum_minor, featured:Boolean(o.featured),
    }))});
  });

  router.post('/shop/offers', signedIn, async (req,res) => {
    const actor = currentActor(res);
    requireRole(actor,'shop');
    const input = proposal.parse(req.body);
    const data=input.banner?await encodeBanner(input.banner,false,200000):undefined;
    const id = await db.transaction(async tx=>{
      const offer_id=await submit(tx,actor.id,input);
      if(data) await tx('offer_banners').insert({offer_id,image:data});
      return offer_id;
    });
    res.status(201).json({id});
  });
  router.post('/admin/offers/:id', signedIn, async (req,res) => {
    const actor = currentActor(res);
    requireRole(actor,'admin');
    const id = uuid.parse(req.params.id);
    const input = decision.parse(req.body);
    await db.transaction(tx => review(tx,actor.id,id,input),{isolationLevel:'read committed'});
    res.sendStatus(204);
  });

  for (const admin of [false,true]) {
    router.get(admin ? '/admin/offers' : '/shop/offers', signedIn, async (_req,res) => {
      const actor = currentActor(res);
      requireRole(actor,admin ? 'admin' : 'shop');
      const query = listed(db).leftJoin(usage(db).as('u'),'u.offer_id','o.id')
        .leftJoin('offer_banners as b','b.offer_id','o.id').select('b.offer_id as banner')
        .select('o.*','p.name as product','l.name as shop','s.price_minor as current','u.used','u.saved','u.orders',
          db.raw('EXISTS (?) AS changed',[unchanged(db)]))
        .orderByRaw("o.status = 'pending' DESC").orderBy('o.created_at','desc');
      if (admin) query.whereNot('o.status','draft');
      else query.join('location_memberships as m','m.location_id','o.location_id')
        .where({'m.user_id':actor.id, 'm.can_inventory':true, 'l.active':true});
      const items = await query;
      const products = admin ? [] : await db('location_products as s')
        .join('locations as l','l.id','s.location_id')
        .join('products as p','p.id','s.product_id')
        .join('location_memberships as m','m.location_id','l.id')
        .where({'m.user_id':actor.id,'m.can_inventory':true,'l.active':true,'l.kind':'shop',
          's.active':true,'s.review_blocked':false})
        .select('s.location_id','s.product_id','p.name','p.unit','s.price_minor','l.name as shop')
        .orderBy('l.name').orderBy('p.name');
      const now = new Date();
      res.json({products,items:items.map(o => ({
        ...o, description:describe(o), priceMinor:unitPrice(o),
        displayStatus: o.status !== 'approved' ? o.status :
          o.ends_at <= now ? 'expired' : Number(o.changed) || Number(o.current) !== Number(o.original_minor) ? 'price changed' :
          Number(o.used) >= o.quantity_limit ? 'sold out' : o.starts_at > now ? 'scheduled' : 'active',
      }))});
    });
  }
  return router;
}
