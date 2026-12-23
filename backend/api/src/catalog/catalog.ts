import { latest, requireVerified, verification, versionInput } from '../vendors/applications.js';
import { notify } from '../admin/access.js';
import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { HttpError } from '../http.js';
import { currentActor, requireRole, type Actor } from '../identity/identity.js';
import { recordAdminAudit } from '../admin/controls.js';

export interface LocationRow {
  id: string;
  kind: 'warehouse' | 'shop';
  name: string;
  pickup_address: string;
  active: boolean | number;
}

export interface AreaRow {
  id: string;
  name: string;
  fee_minor: number;
  active: boolean | number;
}

export interface InventoryRow {
  location_id: string;
  product_id: string;
  price_minor: number;
  on_hand: number;
  reserved: number;
  active: boolean | number;
}

interface Listing extends InventoryRow {
  name: string;
  unit: string;
}

export const uuid = z.uuid().transform((value) => value.toLowerCase());
const shortName = z.string().trim().min(1).max(120);
const price = z.number().int().min(1).max(10_000_000);
const quantity = z.number().int().min(0).max(1_000_000);
export const pagination = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
const locationQuery = pagination.extend({ kind: z.enum(['warehouse', 'shop']).optional() });
const productQuery = pagination.extend({ q: z.string().trim().max(100).optional() });
const categoryInput = z.strictObject({ name: shortName, slug: z.string().trim().min(1).max(140).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), parentId: uuid.optional().nullable() });
const variantInput = z.strictObject({ skuCode: z.string().trim().min(1).max(80), name: shortName, priceMinor: price, onHand: quantity });
const mediaInput = z.strictObject({ url: z.url().max(1000), thumbnailUrl: z.url().max(1000).optional(), sortOrder: z.number().int().min(0).max(10000).default(0) });

const newProduct = z.strictObject({
  name: z.string().trim().min(1).max(160),
  unit: z.string().trim().min(1).max(40),
  priceMinor: price,
  onHand: quantity,
});
const updateProduct = z.strictObject({
  priceMinor: price.optional(),
  stockDelta: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  active: z.boolean().optional(),
}).refine((input) => Object.keys(input).length > 0);
const newShop = z.strictObject({
  name: shortName,
  pickupAddress: z.string().trim().min(1).max(300),
  shopEmail: z.string().trim().max(254).pipe(z.email()).transform((value) => value.toLowerCase()),
});
const newArea = z.strictObject({ name: shortName, feeMinor: z.number().int().min(0).max(10_000_000) });
const updateArea = z.strictObject({
  feeMinor: z.number().int().min(0).max(10_000_000).optional(),
  active: z.boolean().optional(),
}).refine((input) => Object.keys(input).length > 0);

export function pageResult<T>(items: T[], page: number, limit: number) {
  return { items: items.slice(0, limit), page, hasMore: items.length > limit };
}

export function publicLocation(row: LocationRow) {
  return { id: row.id, kind: row.kind, name: row.name };
}

export function areaView(row: AreaRow) {
  return { id: row.id, name: row.name, feeMinor: row.fee_minor, active: Boolean(row.active) };
}

function listingView(row: Listing, privateView: boolean) {
  return {
    id: row.product_id, name: row.name, unit: row.unit,
    priceMinor: row.price_minor, available: row.on_hand - row.reserved,
    ...(privateView && { onHand: row.on_hand, reserved: row.reserved, active: Boolean(row.active) }),
  };
}

export async function managesLocation(db: Knex, actor: Actor, location: LocationRow, operation: 'inventory'|'pack'|'cancel'='inventory') {
  if (actor.role === 'admin') return location.kind === 'warehouse';
  if (actor.role !== 'shop' || location.kind !== 'shop') return false;
  const member = await db('location_memberships').where({ location_id: location.id, user_id: actor.id }).first();
  if (!member || !location.active) return false;
  if (operation==='inventory') return Boolean(member.can_inventory);
  return Boolean(member.can_pack) && (operation!=='cancel' || member.staff_role!=='employee');
}

async function managedLocation(db: Knex, actor: Actor, id: string) {
  requireRole(actor, 'shop', 'admin');
  const location = await db<LocationRow>('locations').where({ id }).first();
  if (!location || !(await managesLocation(db, actor, location))) {
    throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Location not found.');
  }
  return location;
}

async function listProducts(db: Knex, locationId: string, query: unknown, privateView: boolean) {
  const { q, page, limit } = productQuery.parse(query);
  const listing = db('location_products as stock').join('products as product', 'product.id', 'stock.product_id')
    .where('stock.location_id', locationId).select<Listing[]>('stock.*', 'product.name', 'product.unit');
  if (q) listing.whereRaw('LOCATE(?, product.name) > 0', [q]);
  if (!privateView) listing.where('stock.active', true);
  const rows = await listing.orderBy('product.name').orderBy('product.id').limit(limit + 1).offset((page - 1) * limit);
  return pageResult(rows.map((row) => listingView(row, privateView)), page, limit);
}

export function catalogRoutes(db: Knex, signedIn: RequestHandler) {
  const router = Router();

  router.get('/locations', async (req, res) => {
    const { kind, page, limit } = locationQuery.parse(req.query);
    const query = db<LocationRow>('locations').where({ active: true });
    if (kind) query.where({ kind });
    const rows = await query.orderBy('name').orderBy('id').limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows.map(publicLocation), page, limit));
  });

  router.get('/delivery-areas', async (req, res) => {
    const { page, limit } = pagination.parse(req.query);
    const rows = await db<AreaRow>('delivery_areas').where({ active: true })
      .orderBy('name').orderBy('id').limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows.map(areaView), page, limit));
  });

  router.get('/categories', async (_req, res) => {
    const rows = await db('categories').where({ active: true }).orderBy('name').select('id', 'parent_id as parentId', 'name', 'slug');
    res.json({ items: rows });
  });

  router.get('/locations/:id/products', async (req, res) => {
    const id = uuid.parse(req.params.id);
    if (!(await db('locations').where({ id, active: true }).first())) {
      throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Location not found.');
    }
    res.json(await listProducts(db, id, req.query, false));
  });

  router.get('/staff/locations', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'shop', 'admin');
    const { kind, page, limit } = locationQuery.parse(req.query);
    const query = db<LocationRow>('locations').select('locations.*');
    if (kind) query.where('locations.kind', kind);
    if (actor.role === 'shop') {
      query.join('location_memberships as membership', 'membership.location_id', 'locations.id')
        .where('membership.user_id', actor.id).where('locations.kind', 'shop')
        .where('locations.active',true).where('membership.can_inventory',true);
    }
    const rows = await query.orderBy('locations.name').orderBy('locations.id').limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows.map((row) => ({
      ...publicLocation(row), pickupAddress: row.pickup_address, active: Boolean(row.active),
    })), page, limit));
  });

  router.get('/staff/locations/:id/products', signedIn, async (req, res) => {
    const location = await managedLocation(db, currentActor(res), uuid.parse(req.params.id));
    res.json(await listProducts(db, location.id, req.query, true));
  });

  router.post('/staff/locations/:id/products', signedIn, async (req, res) => {
    const actor = currentActor(res);
    const location = await managedLocation(db, actor, uuid.parse(req.params.id));
    const input = newProduct.parse(req.body);
    const item = await db.transaction(async (tx) => {
      const product = { id: randomUUID(), name: input.name, unit: input.unit };
      const inventory = { location_id: location.id, product_id: product.id, price_minor: input.priceMinor,
        on_hand: input.onHand, reserved: 0, active: true };
      await tx('products').insert(product);
      await tx('location_products').insert(inventory);
      await tx('inventory_events').insert({
        id: randomUUID(), location_id: location.id, product_id: product.id, actor_id: actor.id,
        event_type: 'created', stock_delta: input.onHand, price_minor: input.priceMinor, active: true,
      });
      if (actor.role === 'admin') await recordAdminAudit(tx, actor.id, { action: 'inventory_created', entityType: 'product', entityId: product.id, details: { locationId: location.id } });
      return { ...inventory, name: product.name, unit: product.unit };
    });
    res.status(201).json({ item: listingView(item, true) });
  });

  router.patch('/staff/locations/:id/products/:productId', signedIn, async (req, res) => {
    const actor = currentActor(res);
    const location = await managedLocation(db, actor, uuid.parse(req.params.id));
    const productId = uuid.parse(req.params.productId);
    const input = updateProduct.parse(req.body);
    const item = await db.transaction(async (tx) => {
      const key = { location_id: location.id, product_id: productId };
      const row = await tx<InventoryRow>('location_products').where(key).forUpdate().first();
      if (!row) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
      const delta = input.stockDelta ?? 0;
      const onHand = row.on_hand + delta;
      if (onHand < row.reserved || onHand > 1_000_000) {
        throw new HttpError(409, 'STOCK_CONFLICT', 'The adjustment exceeds the allowed or unreserved stock.');
      }
      const values = { on_hand: onHand, price_minor: input.priceMinor ?? row.price_minor, active: input.active ?? row.active };
      await tx('location_products').where(key).update(values);
      await tx('inventory_events').insert({
        id: randomUUID(), ...key, actor_id: actor.id, event_type: 'updated',
        stock_delta: delta, price_minor: values.price_minor, active: values.active,
      });
      if (actor.role === 'admin') await recordAdminAudit(tx, actor.id, { action: 'inventory_updated', entityType: 'product', entityId: productId, details: { locationId: location.id, stockDelta: delta } });
      const product = await tx<{ id: string; name: string; unit: string }>('products').where({ id: productId }).first();
      if (!product) throw new Error('Inventory product relationship missing.');
      return { ...row, ...values, ...product };
    });
    res.json({ item: listingView(item, true) });
  });

  router.post('/staff/locations/:id/products/:productId/variants', signedIn, async (req, res) => {
    const actor = currentActor(res);
    const location = await managedLocation(db, actor, uuid.parse(req.params.id));
    const productId = uuid.parse(req.params.productId);
    const input = variantInput.parse(req.body);
    if (!(await db('location_products').where({ location_id: location.id, product_id: productId }).first())) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
    const variant = { id: randomUUID(), location_id: location.id, product_id: productId, sku_code: input.skuCode, name: input.name, price_minor: input.priceMinor, on_hand: input.onHand, reserved: 0, active: true };
    try { await db('product_variants').insert(variant); } catch (error) { if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw new HttpError(409, 'SKU_EXISTS', 'This SKU already exists for the shop.'); throw error; }
    if (actor.role === 'admin') await recordAdminAudit(db, actor.id, { action:'variant_created',entityType:'variant',entityId:variant.id });
    res.status(201).json({ variant });
  });

  router.get('/staff/locations/:id/products/:productId/variants', signedIn, async (req, res) => {
    const location = await managedLocation(db, currentActor(res), uuid.parse(req.params.id));
    const items = await db('product_variants').where({ location_id: location.id, product_id: uuid.parse(req.params.productId) }).orderBy('name');
    res.json({ items });
  });

  router.patch('/staff/locations/:id/products/:productId/variants/:variantId', signedIn, async (req, res) => {
    const actor = currentActor(res);
    const location = await managedLocation(db, actor, uuid.parse(req.params.id));
    const input = variantInput.partial().refine((value) => Object.keys(value).length > 0).parse(req.body);
    const key = { id: uuid.parse(req.params.variantId), location_id: location.id, product_id: uuid.parse(req.params.productId) };
    const changed = await db('product_variants').where(key).update({ ...(input.skuCode !== undefined && { sku_code: input.skuCode }), ...(input.name !== undefined && { name: input.name }), ...(input.priceMinor !== undefined && { price_minor: input.priceMinor }), ...(input.onHand !== undefined && { on_hand: input.onHand }) });
    if (!changed && !(await db('product_variants').where(key).first())) throw new HttpError(404, 'VARIANT_NOT_FOUND', 'Variant not found.');
    if (actor.role === 'admin') await recordAdminAudit(db, actor.id, { action:'variant_updated',entityType:'variant',entityId:key.id });
    res.status(204).end();
  });

  router.post('/staff/locations/:id/products/:productId/media', signedIn, async (req, res) => {
    const actor = currentActor(res);
    const location = await managedLocation(db, actor, uuid.parse(req.params.id));
    const productId = uuid.parse(req.params.productId);
    const input = mediaInput.parse(req.body);
    if (!(await db('location_products').where({ location_id: location.id, product_id: productId }).first())) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
    const media = { id: randomUUID(), location_id: location.id, product_id: productId, url: input.url, thumbnail_url: input.thumbnailUrl ?? null, sort_order: input.sortOrder };
    await db('product_media').insert(media);
    if (actor.role === 'admin') await recordAdminAudit(db, actor.id, { action:'media_created',entityType:'media',entityId:media.id });
    res.status(201).json({ media });
  });

  router.get('/staff/locations/:id/products/:productId/media', signedIn, async (req, res) => {
    const location = await managedLocation(db, currentActor(res), uuid.parse(req.params.id));
    const items = await db('product_media').where({ location_id: location.id, product_id: uuid.parse(req.params.productId) }).orderBy('sort_order');
    res.json({ items });
  });

  router.delete('/staff/locations/:id/products/:productId/media/:mediaId', signedIn, async (req, res) => {
    const location = await managedLocation(db, currentActor(res), uuid.parse(req.params.id));
    const actor = currentActor(res);
    const removed = await db('product_media').where({ id: uuid.parse(req.params.mediaId), location_id: location.id, product_id: uuid.parse(req.params.productId) }).delete();
    if (!removed) throw new HttpError(404, 'MEDIA_NOT_FOUND', 'Media not found.');
    if (actor.role === 'admin') await recordAdminAudit(db, actor.id, { action:'media_deleted',entityType:'media',entityId:uuid.parse(req.params.mediaId) });
    res.status(204).end();
  });

  router.get('/admin/shop-applications', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const { page, limit } = pagination.parse(req.query);
    const rows = await db('shop_applications as application')
      .join('users as owner', 'owner.id', 'application.user_id')
      .where('application.status', z.enum(['pending','rejected','approved']).default('pending').parse(req.query.status))
      .select('application.user_id as id', 'owner.name', 'owner.email', 'application.shop_name as shopName',
        'application.pickup_address as pickupAddress')
      .orderBy('application.submitted_at').orderBy('application.user_id')
      .limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows, page, limit));
  });

  router.get('/admin/shop-applications/:id/history',signedIn,async(req,res)=>{
    requireRole(currentActor(res),'admin');
    const user_id=uuid.parse(req.params.id);
    const versions=await db('application_versions').where({user_id}).orderBy('version','desc');
    const documents=await db('verification_documents').where({user_id});
    const decisions=await db('approval_decisions').where({user_id}).orderBy('id','desc');
    res.json({versions,documents,decisions});
  });

  router.post('/admin/shop-applications/:id/verify',signedIn,async(req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'admin');
    const user_id=uuid.parse(req.params.id);
    const {version,kind,status}=verification.parse(req.body);
    await db.transaction(async tx=>{
      const app=await tx('shop_applications').where({user_id}).forUpdate().first();
      if (app?.status!=='pending' || version!==await latest(tx,user_id)) throw new HttpError(409,'STALE','Refresh this application.');
      const target=tx('verification_documents').where({user_id,version,kind});
      if (status==='verified') target.where(q=>q.whereNull('expires_on').orWhere('expires_on','>=',new Date().toISOString().slice(0,10)));
      const changed=await target.update({status,checked_by:actor.id,checked_at:new Date()});
      if (!changed) throw new HttpError(409,'INVALID_DOCUMENT','Missing or expired document.');
      await recordAdminAudit(tx,actor.id,{action:'document_'+status,entityType:'vendor',entityId:user_id,details:{kind,version}});
    });
    res.sendStatus(204);
  });

  router.post('/admin/shop-applications/:id/review', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'admin');
    const id = uuid.parse(req.params.id);
    const { decision, reason, version } = z.strictObject({version:versionInput, reason: z.string().trim().min(1).max(500), decision: z.enum(['approved', 'rejected','reopened']) }).parse(req.body);
    await db.transaction(async (tx) => {
      const application = await tx('shop_applications').where({ user_id: id }).forUpdate().first();
      if (!application) throw new HttpError(404, 'APPLICATION_NOT_FOUND', 'Shop application not found.');
      if (version!==await latest(tx,id)) throw new HttpError(409,'STALE','Refresh this application.');
      const review={user_id:id,version,reviewer_id:actor.id,decision,reason};
      if (decision==='reopened') {
        if (application.status!=='rejected') throw new HttpError(409,'NOT_REJECTED','Only rejected applications may be reopened.');
        if (await tx('approval_decisions').where({user_id:id,version,decision}).first()) return;
        await tx('approval_decisions').insert(review);
        await tx('users').where({id}).update({vendor_status_reason:'You can now resubmit. '+reason.slice(0,460)});
        await recordAdminAudit(tx,actor.id,{action:'application_reopened',entityType:'vendor',entityId:id,reason});
        return;
      }
      if (application.status !== 'pending') {
        if (application.status === decision) return;
        throw new HttpError(409, 'APPLICATION_REVIEWED', 'This application has already been reviewed.');
      }
      await tx('approval_decisions').insert(review);
      if (decision === 'approved') {
        await requireVerified(tx,id,version);
        const location = {
          id: randomUUID(), kind: 'shop', name: application.shop_name, pickup_address: application.pickup_address, active: true,
        };
        await tx('locations').insert(location);
        await tx('vendor_profiles').insert({location_id:location.id,legal_name:location.name});
        await tx('location_memberships').insert({ location_id: location.id, user_id: id });
        await tx('users').where({ id, role: 'shop' }).update({ active: true, vendor_status: 'approved', vendor_status_reason: null, vendor_status_changed_by: actor.id, vendor_status_changed_at: new Date() });
      } else {
        await tx('users').where({ id, role: 'shop' }).update({ vendor_status: 'rejected', vendor_status_reason: reason, vendor_status_changed_by: actor.id, vendor_status_changed_at: new Date() });
      }
      await tx('shop_applications').where({ user_id: id })
        .update({ status: decision, reviewed_by: actor.id, reviewed_at: new Date() });
      await notify(tx, id, 'Application ' + decision + ' - ' + reason);
      await recordAdminAudit(tx, actor.id, { reason, action: `vendor_application_${decision}`, entityType: 'vendor', entityId: id, details: { decision } });
    });
    res.status(204).end();
  });

  router.post('/admin/shops', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const input = newShop.parse(req.body);
    const location = await db.transaction(async (tx) => {
      const manager = await tx('users').where({ email: input.shopEmail, role: 'shop', active: true }).first();
      if (!manager) throw new HttpError(422, 'SHOP_ACCOUNT_REQUIRED', 'An active shop account is required.');
      const row: LocationRow = {
        id: randomUUID(), kind: 'shop', name: input.name, pickup_address: input.pickupAddress, active: true,
      };
      await tx('locations').insert(row);
      await tx('vendor_profiles').insert({location_id:row.id,legal_name:row.name});
      await tx('location_memberships').insert({ location_id: row.id, user_id: manager.id });
      await tx('users').where({ id: manager.id }).update({ vendor_status: 'approved' });
      await recordAdminAudit(tx, currentActor(res).id, { action: 'shop_created', entityType: 'shop', entityId: row.id, details: { managerId: manager.id } });
      return row;
    });
    res.status(201).json({ location: publicLocation(location) });
  });

  router.post('/admin/categories', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const input = categoryInput.parse(req.body);
    const category = { id: randomUUID(), parent_id: input.parentId ?? null, name: input.name, slug: input.slug, active: true };
    try { await db('categories').insert(category); } catch (error) { if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw new HttpError(409, 'CATEGORY_EXISTS', 'Category slug already exists.'); throw error; }
    await recordAdminAudit(db, currentActor(res).id, { action: 'category_created', entityType: 'category', entityId: category.id });
    res.status(201).json({ category: { id: category.id, parentId: category.parent_id, name: category.name, slug: category.slug, active: true } });
  });

  router.patch('/admin/categories/:id', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const input = categoryInput.partial().refine((value) => Object.keys(value).length > 0).parse(req.body);
    const id = uuid.parse(req.params.id);
    const changed = await db('categories').where({ id }).update({ ...(input.name !== undefined && { name: input.name }), ...(input.slug !== undefined && { slug: input.slug }), ...(input.parentId !== undefined && { parent_id: input.parentId }), ...(req.body.active !== undefined && { active: z.boolean().parse(req.body.active) }) });
    if (!changed && !(await db('categories').where({ id }).first())) throw new HttpError(404, 'CATEGORY_NOT_FOUND', 'Category not found.');
    await recordAdminAudit(db, currentActor(res).id, { action: 'category_updated', entityType: 'category', entityId: id, details: input });
    res.status(204).end();
  });

  router.patch('/admin/shops/:id', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const { active } = z.strictObject({ active: z.boolean() }).parse(req.body);
    const key = { id: uuid.parse(req.params.id), kind: 'shop' as const };
    const changed = await db<LocationRow>('locations').where(key).update({ active });
    if (!changed && !(await db<LocationRow>('locations').where(key).first())) {
      throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Shop not found.');
    }
    await recordAdminAudit(db, currentActor(res).id, { action: active ? 'shop_activated' : 'shop_deactivated', entityType: 'shop', entityId: key.id });
    res.status(204).end();
  });

  router.post('/admin/shops/:id/suspend', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'admin');
    const reason = z.strictObject({ reason: z.string().trim().min(1).max(500) }).parse(req.body).reason;
    const locationId = uuid.parse(req.params.id);
    await db.transaction(async (tx) => {
      const location = await tx<LocationRow>('locations').where({ id: locationId, kind: 'shop' }).first();
      if (!location) throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Shop not found.');
      const member = await tx('location_memberships').where({ location_id: locationId, staff_role:'owner' }).first('user_id');
      if (!member) throw new HttpError(409, 'SHOP_OWNER_MISSING', 'Shop owner not found.');
      await tx('users').where({ id: member.user_id, role: 'shop' }).update({ active: false, vendor_status: 'suspended', vendor_status_reason: reason, vendor_status_changed_by: actor.id, vendor_status_changed_at: new Date() });
      await tx('locations').where({ id: locationId }).update({ active: false });
      await tx('sessions').where({ user_id: member.user_id }).delete();
      await notify(tx, member.user_id, 'Shop suspended - ' + reason);
      await recordAdminAudit(tx, actor.id, { action: 'vendor_suspended', entityType: 'vendor', entityId: member.user_id, reason, details: { locationId } });
    });
    res.status(204).end();
  });

  router.post('/admin/shops/:id/reactivate', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'admin');
    const locationId = uuid.parse(req.params.id);
    await db.transaction(async (tx) => {
      const location = await tx<LocationRow>('locations').where({ id: locationId, kind: 'shop' }).first();
      if (!location) throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Shop not found.');
      const member = await tx('location_memberships').where({ location_id: locationId, staff_role:'owner' }).first('user_id');
      if (!member) throw new HttpError(409, 'SHOP_OWNER_MISSING', 'Shop owner not found.');
      await tx('users').where({ id: member.user_id, role: 'shop' }).update({ active: true, vendor_status: 'approved', vendor_status_reason: null, vendor_status_changed_by: actor.id, vendor_status_changed_at: new Date() });
      await tx('locations').where({ id: locationId }).update({ active: true });
      await notify(tx, member.user_id, 'Shop reactivated.');
      await recordAdminAudit(tx, actor.id, { action: 'vendor_reactivated', entityType: 'vendor', entityId: member.user_id, details: { locationId } });
    });
    res.status(204).end();
  });

  router.get('/admin/delivery-areas', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const { page, limit } = pagination.parse(req.query);
    const rows = await db<AreaRow>('delivery_areas').orderBy('name').orderBy('id')
      .limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows.map(areaView), page, limit));
  });

  router.post('/admin/delivery-areas', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const input = newArea.parse(req.body);
    const row = { id: randomUUID(), name: input.name, fee_minor: input.feeMinor, active: true };
    try {
      await db('delivery_areas').insert(row);
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw new HttpError(409, 'AREA_EXISTS', 'A delivery area already uses that name.');
      }
      throw error;
    }
    await recordAdminAudit(db, currentActor(res).id, { action: 'delivery_area_created', entityType: 'delivery_area', entityId: row.id });
    res.status(201).json({ area: areaView(row) });
  });

  router.patch('/admin/delivery-areas/:id', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const input = updateArea.parse(req.body);
    const key = { id: uuid.parse(req.params.id) };
    const values = {
      ...(input.feeMinor !== undefined && { fee_minor: input.feeMinor }),
      ...(input.active !== undefined && { active: input.active }),
    };
    const changed = await db<AreaRow>('delivery_areas').where(key).update(values);
    if (!changed && !(await db<AreaRow>('delivery_areas').where(key).first())) {
      throw new HttpError(404, 'AREA_NOT_FOUND', 'Delivery area not found.');
    }
    await recordAdminAudit(db, currentActor(res).id, { action: 'delivery_area_updated', entityType: 'delivery_area', entityId: key.id, details: values });
    res.status(204).end();
  });

  return router;
}
