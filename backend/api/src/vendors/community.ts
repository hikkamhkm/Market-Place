import { createHash, randomUUID } from 'node:crypto';
import { raw, Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import sharp from 'sharp';
import { z } from 'zod';
import { notify } from '../admin/access.js';
import { recordAdminAudit } from '../admin/controls.js';
import { uuid } from '../catalog/catalog.js';
import { HttpError } from '../http.js';
import { currentActor, requireRole, type Actor } from '../identity/identity.js';
import { checkoutInput } from '../orders/model.js';

const missing = () => new HttpError(404, 'NOT_FOUND', 'This record is unavailable.');
const conflict = (message:string) => new HttpError(409, 'COMMUNITY_CONFLICT', message);
const message = (max:number) => z.string().trim().min(1).max(max);
const preference = z.discriminatedUnion('action', [
  z.strictObject({action:z.literal('favourite'), locationId:uuid, enabled:z.boolean()}),
  z.strictObject({action:z.literal('marketing'), enabled:z.boolean()}),
  z.strictObject({action:z.literal('deleteAddress'), id:uuid}),
  z.strictObject({action:z.literal('view'), productId:uuid, locationId:uuid}),
  z.strictObject({action:z.literal('address'), label:message(50), areaId:uuid, isDefault:z.boolean(),
    address:checkoutInput.shape.deliveryAddress, phone:checkoutInput.shape.contactPhone,
    latitude:z.number().min(-90).max(90).optional(), longitude:z.number().min(-180).max(180).optional(),
    instructions:z.string().trim().max(300).optional()})
]);

async function preferences(db:Knex, customer_id:string) {
  const favourites = await db('favourite_shops as f').join('locations as l','l.id','f.location_id')
    .where({customer_id,'l.active':true}).pluck('f.location_id');
  const addresses = await db('saved_addresses').where({customer_id})
    .select('id','label','address','phone','area_id as areaId','latitude','longitude','instructions','is_default as isDefault')
    .orderBy('is_default','desc').orderBy('label');
  const settings = await db('customer_preferences').where({customer_id}).first();
  return {favourites, marketing:Boolean(settings?.marketing), addresses:addresses.map(a=>({
    ...a, latitude:a.latitude??undefined, longitude:a.longitude??undefined,
    instructions:a.instructions??undefined, isDefault:Boolean(a.isDefault)
  }))};
}

async function savePreference(tx:Knex, customer_id:string, input:z.infer<typeof preference>) {
  if(input.action==='view') {
    const key={location_id:input.locationId, product_id:input.productId};
    if(!await tx('location_products as p').join('locations as l','l.id','p.location_id')
      .where({...key,'p.active':true,'p.review_blocked':false,'l.active':true}).first()) throw missing();
    await tx('product_views').insert({...key,customer_id,viewed_on:tx.raw('DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE))')}).onConflict().ignore();
    return;
  }
  if(input.action==='marketing') {
    await tx('customer_preferences').insert({customer_id,marketing:input.enabled})
      .onConflict('customer_id').merge(['marketing']);
    return;
  }
  if(input.action==='favourite') {
    const key={customer_id, location_id:input.locationId};
    if(!input.enabled) await tx('favourite_shops').where(key).delete();
    else {
      if(!await tx('locations').where({id:input.locationId,kind:'shop',active:true}).first()) throw missing();
      await tx('favourite_shops').insert(key).onConflict().ignore();
    }
    return;
  }
  // Serialize competing default address writes, including the first insert.
  await tx('users').where({id:customer_id}).forUpdate().first('id');
  const saved=()=>tx('saved_addresses').where({customer_id});
  if(input.action==='deleteAddress') {
    const row=await saved().where({id:input.id}).first();
    if(!row) throw missing();
    await saved().where({id:input.id}).delete();
    if(row.is_default) {
      const next=await saved().orderBy('id').first();
      if(next) await saved().where({id:next.id}).update({is_default:true});
    }
    return;
  }
  if((input.latitude===undefined)!==(input.longitude===undefined))
    throw new HttpError(400,'INVALID_PIN','Provide both coordinates.');
  if(!await tx('delivery_areas').where({id:input.areaId,active:true}).first()) throw missing();
  const count=Number((await saved().count('* as n').first())?.n);
  if(count>=25) throw conflict('Remove an address before saving another.');
  if(input.isDefault) await saved().update({is_default:false});
  const {label,address,phone,latitude,longitude,instructions}=input;
  await tx('saved_addresses').insert({id:randomUUID(), customer_id,label,address,phone,latitude,longitude,
    instructions,area_id:input.areaId,is_default:count===0||input.isDefault});
}

const stars=z.number().int().min(1).max(5);
const feedback=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('review'),quality:stars,packaging:stars,service:stars,rider:stars,
    comment:z.string().trim().max(800)}),
  z.strictObject({action:z.literal('complaint'),category:z.enum(['Wrong product','Missing product','Damaged product',
    'Expired product','Poor quality','Delivery delay','Payment issue','Other']),description:message(1000)})
]);
const open=['open','investigating'];
const rating='(r.quality+r.packaging+r.service)/3';
const reviewFields=['r.id','r.quality','r.packaging','r.service','r.comment','r.reply','r.created_at as createdAt'];
const ticketFields=['c.id','c.category','c.description','c.status','c.response','c.resolution','c.created_at as createdAt'];

async function saveFeedback(tx:Knex, customer_id:string, order_id:string, input:z.infer<typeof feedback>) {
  const order=await tx('orders').where({id:order_id,customer_id}).forUpdate().first();
  if(!order) throw missing();
  const id=randomUUID();
  if(input.action==='review') {
    if(order.status!=='delivered') throw conflict('Only delivered orders can be rated.');
    if(await tx('shop_reviews').where({order_id}).first()) throw conflict('This order has already been reviewed.');
    const {quality,packaging,service,rider,comment}=input;
    await tx('shop_reviews').insert({id,order_id,quality,packaging,service,rider,comment});
  } else {
    const {category,description}=input;
    if(await tx('order_complaints').where({order_id,category}).whereIn('status',open).first())
      throw conflict('This issue is already under review.');
    await tx('order_complaints').insert({id,order_id,category,description});
    const admins=await tx('users as u').leftJoin('admin_permissions as p','p.user_id','u.id')
      .where({'u.role':'admin','u.active':true}).where(q=>q.whereNull('p.scope').orWhereIn('p.scope',['platform','vendor']))
      .pluck('u.id');
    for(const admin of admins) await notify(tx,admin,'New complaint on order #'+order_id.slice(0,8)+' – '+category);
    await notify(tx,customer_id,'Support received your report for order #'+order_id.slice(0,8)+'.');
  }
  return {id};
}

const mod=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('moderate'),id:uuid,hidden:z.boolean(),reason:message(500)}),
  z.strictObject({action:z.literal('resolve'),id:uuid,status:z.enum(['investigating','refund','replacement','rejected','resolved']),reason:message(500)})
]);
async function moderate(tx:Knex, actor:Actor, input:z.infer<typeof mod>) {
  const review=input.action==='moderate';
  const table=review?'shop_reviews':'order_complaints';
  const entry=await tx(table).where({id:input.id}).forUpdate().first();
  if(!entry) throw missing();
  const order=await tx('orders').where({id:entry.order_id}).first();
  const prefix='Order #'+entry.order_id.slice(0,8)+' – ';
  if(review) {
    if(Boolean(entry.hidden)===input.hidden) throw conflict('This review was already updated.');
    await tx(table).where({id:input.id}).update({hidden:input.hidden});
  } else {
    if(!open.includes(entry.status)||entry.status===input.status) throw conflict('This case was already updated.');
    await tx(table).where({id:input.id}).update({status:input.status,resolution:input.reason});
    const owners=await tx('location_memberships').where({location_id:order.location_id,staff_role:'owner'}).pluck('user_id');
    for(const owner of owners) await notify(tx,owner,prefix+'Complaint '+input.status+'.');
  }
  const status=review?(input.hidden?'hidden':'restored'):input.status;
  await notify(tx,order.customer_id,prefix+(review?'Review ':'Complaint decision – ')+status+'. '+input.reason);
  await recordAdminAudit(tx,actor.id,{action:review?'review_moderated':'complaint_updated',
    entityType:review?'review':'complaint',entityId:input.id,reason:input.reason,details:{status,orderId:entry.order_id}});
}

const threshold=z.number().int().min(1).max(1_000_000);
const ownerAction=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('thresholds'),low:threshold,critical:threshold}),
  z.strictObject({action:z.literal('reply'),id:uuid,text:message(800)}),
  z.strictObject({action:z.literal('respond'),id:uuid,text:message(800)})
]);
async function owner(db:Knex,actor:Actor,location_id:string,lock=false) {
  requireRole(actor,'shop');
  const q=db('locations as l').join('location_memberships as m','m.location_id','l.id')
    .where({'l.id':location_id,'l.active':true,'l.kind':'shop','m.user_id':actor.id,'m.staff_role':'owner'});
  if(lock) q.forUpdate();
  if(!await q.first()) throw missing();
}

async function respond(tx:Knex, location_id:string,input:z.infer<typeof ownerAction>) {
  if(input.action==='thresholds') {
    if(input.critical>=input.low) throw new HttpError(400,'INVALID_THRESHOLDS','Critical must be below low stock.');
    await tx('stock_alert_settings').insert({location_id,low:input.low,critical:input.critical})
      .onConflict('location_id').merge(['low','critical']);
    return;
  }
  const review=input.action==='reply';
  const table=review?'shop_reviews':'order_complaints';
  const entry=await tx(table+' as e').join('orders as o','o.id','e.order_id')
    .where({'e.id':input.id,'o.location_id':location_id}).select('e.*','o.customer_id').forUpdate().first();
  if(!entry||(review?entry.hidden:entry.status!=='investigating')) throw missing();
  if(review?entry.reply:entry.response) throw conflict('A response has already been recorded.');
  await tx(table).where({id:entry.id}).update(review?{reply:input.text}:{response:input.text});
  await notify(tx,entry.customer_id,'Shop response for order #'+entry.order_id.slice(0,8)+' – '+input.text.slice(0,600));
}

async function inventory(db:Knex,location_id:string) {
  const setting=await db('stock_alert_settings').where({location_id}).first();
  const low=setting?.low??10, critical=setting?.critical??5;
  const rows=await db('location_products as l').join('products as p','p.id','l.product_id')
    .where({'l.location_id':location_id,'l.active':true,'l.review_blocked':false})
    .whereRaw('l.on_hand - l.reserved <= ?',[low])
    .select('p.id','p.name','p.unit',db.raw('l.on_hand - l.reserved as available'))
    .orderBy('available').orderBy('p.id');
  return {low,critical,alerts:rows.map(row=>({...row,
    level:Number(row.available)===0?'Out of stock':Number(row.available)<=critical?'Critical':'Low'}))};
}

// Schedule from the server. Repeated scans and concurrent workers share a locked digest.
export async function sendStockAlerts(db:Knex, shopId?:string) {
  const shops=db('locations').where({kind:'shop',active:true});
  if(shopId) shops.where({id:shopId});
  for(const location_id of await shops.pluck('id')) {
    await db.transaction(async tx=>{
      await tx('stock_alert_settings').insert({location_id}).onConflict('location_id').ignore();
      const row=tx('stock_alert_settings').where({location_id});
      const previous=await row.clone().forUpdate().first();
      const {alerts}=await inventory(tx,location_id);
      const digest=alerts.length?createHash('sha256').update(JSON.stringify(
        alerts.map(a=>[a.id,a.level]).sort())).digest('hex'):null;
      if(previous.last_alert===digest) return;
      await row.update({last_alert:digest});
      if(!alerts.length) return;
      const names=alerts.slice(0,3).map(a=>a.name+' ('+a.available+')').join(', ');
      const recipients=await tx('location_memberships').where({location_id,staff_role:'owner'}).pluck('user_id');
      for(const user of recipients) await notify(tx,user,'Stock alert for '+alerts.length+' products. '+names);
    });
  }
}

async function metrics(db:Knex,locationId:string,days:number) {
  // Report by order date in Sri Lanka. Delivered revenue excludes fees and returned goods.
  const from=new Date(Math.floor((Date.now()+19800000)/86400000)*86400000-19800000-(days-1)*86400000);
  const orders=()=>db('orders as o').where('o.location_id',locationId).where('o.created_at','>=',from);
  const delivered=()=>orders().where('o.status','delivered');
  const byDay=await orders().leftJoin('delivery_settlements as s','s.order_id','o.id')
    .select(db.raw("DATE_FORMAT(DATE_ADD(o.created_at, INTERVAL 330 MINUTE),'%Y-%m-%d') as day"),
      db.raw("SUM(CASE WHEN o.status='delivered' THEN o.subtotal_minor - COALESCE(s.credit_minor,0) ELSE 0 END) as sales"),
      db.raw("SUM(o.status='delivered') as delivered, SUM(o.status='cancelled') as cancelled, COUNT(*) as orders"))
    .groupBy('day').orderBy('day','desc');
  const daily=byDay.map(d=>({day:d.day,sales:Number(d.sales),delivered:Number(d.delivered),
    cancelled:Number(d.cancelled),orders:Number(d.orders)}));
  const total=(field:'orders'|'sales'|'delivered'|'cancelled')=>daily.reduce((n,d)=>n+d[field],0);
  const customers=await db.from(delivered().select('o.customer_id').count('* as purchases').groupBy('o.customer_id').as('buyers'))
    .select(db.raw('COUNT(*) as buyers, SUM(purchases>1) as repeats')).first();
  const peak=await orders().select(db.raw('HOUR(DATE_ADD(o.created_at, INTERVAL 330 MINUTE)) as hour'))
    .count('* as n').groupBy('hour').orderBy('n','desc').orderBy('hour').first();
  const items=await delivered().join('delivery_attempts as a','a.order_id','o.id').where('a.outcome','delivered')
    .join('delivery_attempt_items as i','i.attempt_id','a.id').join('products as p','p.id','i.product_id')
    .select('p.name','p.unit','p.id').sum('i.delivered_quantity as units').groupBy('p.id','p.name','p.unit')
    .havingRaw('SUM(i.delivered_quantity)>0').orderBy('units','desc');
  const views=await db('product_views').where({location_id:locationId}).where('viewed_on','>=',new Date(from.getTime()+19800000).toISOString().slice(0,10))
    .count('* as views').countDistinct('customer_id as visitors').first();
  const offers=await delivered().join('offer_redemptions as r','r.order_id','o.id')
    .join('offers as f','f.id','r.offer_id').where('f.location_id',locationId)
    .select('f.id','f.title').count('* as uses').sum('r.discount_minor as discount').groupBy('f.id','f.title');
  return {daily,items,offers,sales:total('sales'),orders:total('orders'),delivered:total('delivered'),
    cancelled:total('cancelled'),buyers:Number(customers?.buyers),repeats:Number(customers?.repeats),
    peak:peak?.hour??null,views:Number(views?.views),visitors:Number(views?.visitors)};
}

async function queue(db:Knex, page:number, locationId?:string) {
  const base=(name:string,alias:string)=>db(name+' as '+alias).join('orders as o','o.id',alias+'.order_id')
    .join('locations as l','l.id','o.location_id').select('o.id as orderId','l.name as shop')
    .offset((page-1)*30).limit(31);
  const reviews=base('shop_reviews','r').select(...reviewFields,'r.hidden',db.raw('ROUND('+rating+',1) as rating'))
    .orderBy('r.created_at','desc').orderBy('r.id');
  const complaints=base('order_complaints','c').select(...ticketFields)
    .orderByRaw("c.status IN ('open','investigating') DESC").orderBy('c.created_at','desc').orderBy('c.id');
  if(locationId) {
    reviews.where({'o.location_id':locationId,'r.hidden':false});
    complaints.where({'o.location_id':locationId,'c.status':'investigating'});
  } else {
    reviews.select('r.rider');
    complaints.select(db.raw('c.evidence IS NOT NULL as hasEvidence'));
  }
  const cases=await complaints, ratings=await reviews;
  return {reviews:ratings.slice(0,30),complaints:cases.slice(0,30),hasMore:cases.length>30||ratings.length>30};
}

export function communityRoutes(db:Knex,signedIn:RequestHandler) {
  const router=Router();
  router.get('/community',signedIn,async (_req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'customer');
    res.json(await preferences(db,actor.id));
  });
  router.post('/community',signedIn,async(req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'customer');
    const input=preference.parse(req.body);
    await db.transaction(tx=>savePreference(tx,actor.id,input));
    if(input.action==='view') { res.sendStatus(204); return; }
    res.json(await preferences(db,actor.id));
  });
  router.get('/community/reviews/:locationId',async(req,res)=>{
    const location_id=uuid.parse(req.params.locationId);
    if(!await db('locations').where({id:location_id,active:true}).first()) throw missing();
    const query=db('shop_reviews as r').join('orders as o','o.id','r.order_id')
      .where({'o.location_id':location_id,'o.status':'delivered','r.hidden':false});
    const summary=await query.clone().select(db.raw('ROUND(AVG('+rating+'),1) as score')).count('* as n').first();
    const reviews=await query.select(...reviewFields,db.raw('ROUND('+rating+',1) as rating'))
      .orderBy('r.created_at','desc').limit(30);
    res.json({rating:Number(summary?.score??0),count:Number(summary?.n),reviews:reviews.map(r=>({...r,rating:Number(r.rating)}))});
  });
  router.get('/community/orders/:id',signedIn,async(req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'customer');
    const order_id=uuid.parse(req.params.id);
    if(!await db('orders').where({id:order_id,customer_id:actor.id}).first()) throw missing();
    const review=await db('shop_reviews as r').where({order_id}).select(...reviewFields,'r.rider','r.hidden').first();
    const complaints=await db('order_complaints as c').where({order_id}).select(...ticketFields,
      db.raw('c.evidence IS NOT NULL as hasEvidence')).orderBy('c.created_at','desc');
    res.json({review,complaints});
  });
  router.post('/community/orders/:id',signedIn,async(req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'customer');
    const id=uuid.parse(req.params.id);
    res.status(201).json(await db.transaction(tx=>saveFeedback(tx,actor.id,id,feedback.parse(req.body))));
  });
  router.post('/community/evidence/:id',signedIn,raw({type:['image/jpeg','image/png','image/webp'],limit:'2mb'}),async(req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'customer');
    const id=uuid.parse(req.params.id);
    const ticket=db('order_complaints').where({id}).whereIn('status',open).whereNull('evidence')
      .whereIn('order_id',db('orders').where({customer_id:actor.id}).select('id'));
    if(!await ticket.clone().first('id')) throw missing();
    let evidence:Buffer;
    try {
      if(!Buffer.isBuffer(req.body)) throw new Error();
      const photo=sharp(req.body,{limitInputPixels:16000000});
      const info=await photo.metadata();
      if(!['jpeg','png','webp'].includes(info.format)||(info.pages??1)>1) throw new Error();
      evidence=await photo.rotate().resize(900,900,{fit:'inside',withoutEnlargement:true}).webp({quality:75}).toBuffer();
      if(evidence.length>300000) throw new Error();
    } catch {
      throw new HttpError(400,'INVALID_PHOTO','Choose a smaller JPG, PNG or WebP photo.');
    }
    if(!await ticket.update({evidence})) throw conflict('Evidence can no longer be added.');
    res.sendStatus(204);
  });
  router.get('/admin/community/evidence/:id',signedIn,async(req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'admin');
    const id=uuid.parse(req.params.id);
    const ticket=await db('order_complaints').where({id}).first('evidence');
    if(!ticket?.evidence) throw missing();
    await recordAdminAudit(db,actor.id,{action:'complaint_evidence_viewed',entityType:'complaint',entityId:id});
    res.type('image/webp').send(ticket.evidence);
  });
  const page=z.coerce.number().int().min(1).max(10000).default(1);
  router.get('/admin/community',signedIn,async(req,res)=>{
    requireRole(currentActor(res),'admin');
    res.json(await queue(db,page.parse(req.query.page)));
  });
  router.post('/admin/community',signedIn,async(req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'admin');
    await db.transaction(tx=>moderate(tx,actor,mod.parse(req.body)));
    res.sendStatus(204);
  });
  router.get('/vendors/community/:locationId',signedIn,async(req,res)=>{
    const id=uuid.parse(req.params.locationId);
    await owner(db,currentActor(res),id);
    const days=z.enum(['1','7','30']).default('7').parse(req.query.days);
    res.json({...await queue(db,page.parse(req.query.page),id),...await inventory(db,id),metrics:await metrics(db,id,Number(days))});
  });
  router.post('/vendors/community/:locationId',signedIn,async(req,res)=>{
    const id=uuid.parse(req.params.locationId);
    const input=ownerAction.parse(req.body);
    await db.transaction(async tx=>{
      await owner(tx,currentActor(res),id,true);
      await respond(tx,id,input);
    });
    res.sendStatus(204);
  });
  return router;
}
