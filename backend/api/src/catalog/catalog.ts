import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { HttpError } from '../http.js';
import { currentActor, requireRole, type Actor } from '../identity/identity.js';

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

export async function managesLocation(db: Knex, actor: Actor, location: LocationRow) {
  if (actor.role === 'admin') return location.kind === 'warehouse';
  if (actor.role !== 'shop' || location.kind !== 'shop') return false;
  return Boolean(await db('location_memberships').where({ location_id: location.id, user_id: actor.id }).first());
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
        .where('membership.user_id', actor.id).where('locations.kind', 'shop');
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
      const product = await tx<{ id: string; name: string; unit: string }>('products').where({ id: productId }).first();
      if (!product) throw new Error('Inventory product relationship missing.');
      return { ...row, ...values, ...product };
    });
    res.json({ item: listingView(item, true) });
  });

  router.get('/admin/shop-applications', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const { page, limit } = pagination.parse(req.query);
    const rows = await db('shop_applications as application')
      .join('users as owner', 'owner.id', 'application.user_id')
      .where('application.status', 'pending')
      .select('application.user_id as id', 'owner.name', 'owner.email', 'application.shop_name as shopName',
        'application.pickup_address as pickupAddress')
      .orderBy('application.submitted_at').orderBy('application.user_id')
      .limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows, page, limit));
  });

  router.post('/admin/shop-applications/:id/review', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'admin');
    const id = uuid.parse(req.params.id);
    const { decision } = z.strictObject({ decision: z.enum(['approved', 'rejected']) }).parse(req.body);
    await db.transaction(async (tx) => {
      const application = await tx('shop_applications').where({ user_id: id }).forUpdate().first();
      if (!application) throw new HttpError(404, 'APPLICATION_NOT_FOUND', 'Shop application not found.');
      if (application.status !== 'pending') {
        if (application.status === decision) return;
        throw new HttpError(409, 'APPLICATION_REVIEWED', 'This application has already been reviewed.');
      }
      if (decision === 'approved') {
        const location = {
          id: randomUUID(), kind: 'shop', name: application.shop_name, pickup_address: application.pickup_address, active: true,
        };
        await tx('locations').insert(location);
        await tx('location_memberships').insert({ location_id: location.id, user_id: id });
        await tx('users').where({ id, role: 'shop' }).update({ active: true, vendor_status: 'approved', vendor_status_reason: null, vendor_status_changed_by: actor.id, vendor_status_changed_at: new Date() });
      } else {
        await tx('users').where({ id, role: 'shop' }).update({ vendor_status: 'rejected', vendor_status_changed_by: actor.id, vendor_status_changed_at: new Date() });
      }
      await tx('shop_applications').where({ user_id: id })
        .update({ status: decision, reviewed_by: actor.id, reviewed_at: new Date() });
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
      await tx('location_memberships').insert({ location_id: row.id, user_id: manager.id });
      await tx('users').where({ id: manager.id }).update({ vendor_status: 'approved' });
      return row;
    });
    res.status(201).json({ location: publicLocation(location) });
  });

  router.patch('/admin/shops/:id', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const { active } = z.strictObject({ active: z.boolean() }).parse(req.body);
    const key = { id: uuid.parse(req.params.id), kind: 'shop' as const };
    const changed = await db<LocationRow>('locations').where(key).update({ active });
    if (!changed && !(await db<LocationRow>('locations').where(key).first())) {
      throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Shop not found.');
    }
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
      const member = await tx('location_memberships').where({ location_id: locationId }).first('user_id');
      if (!member) throw new HttpError(409, 'SHOP_OWNER_MISSING', 'Shop owner not found.');
      await tx('users').where({ id: member.user_id, role: 'shop' }).update({ active: false, vendor_status: 'suspended', vendor_status_reason: reason, vendor_status_changed_by: actor.id, vendor_status_changed_at: new Date() });
      await tx('locations').where({ id: locationId }).update({ active: false });
      await tx('sessions').where({ user_id: member.user_id }).delete();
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
      const member = await tx('location_memberships').where({ location_id: locationId }).first('user_id');
      if (!member) throw new HttpError(409, 'SHOP_OWNER_MISSING', 'Shop owner not found.');
      await tx('users').where({ id: member.user_id, role: 'shop' }).update({ active: true, vendor_status: 'approved', vendor_status_reason: null, vendor_status_changed_by: actor.id, vendor_status_changed_at: new Date() });
      await tx('locations').where({ id: locationId }).update({ active: true });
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
    res.status(204).end();
  });

  return router;
}
