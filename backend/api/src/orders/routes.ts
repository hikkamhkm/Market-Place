import { HttpError } from '../http.js';
import { resolveReturn } from './settlement.js';
import { orderActions, orderStatuses } from '@grocery/shared';
import { Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { pageResult, pagination, uuid, type LocationRow } from '../catalog/catalog.js';
import { currentActor, requireRole, type Actor } from '../identity/identity.js';
import { checkoutQuote, placeOrder } from './checkout.js';
import { missingOrder, performAction } from './fulfillment.js';
import { checkoutInput, idempotencyKey, quoteInput, type DeliveryAttemptRow, type EventRow, type ItemRow, type OrderRow } from './model.js';

const orderQuery = pagination.extend({ status: z.enum(orderStatuses).optional(), locationId: uuid.optional() });
const secureUrl = z.url({protocol:/^https$/}).max(500);
const emptyBody = z.strictObject({}).default({});
const handoverCode = z.string().regex(/^\d{6}$/).optional();

interface OrderViewRow extends OrderRow {
  location_name: string;
  location_kind: LocationRow['kind'];
  rider_id: string | null;
  rider_name: string | null;
}

function scopedOrders(db: Knex, actor: Actor) {
  const orders = db('orders').join('locations', 'orders.location_id', 'locations.id')
    .leftJoin('delivery_assignments as assignments', 'assignments.order_id', 'orders.id')
    .leftJoin('users as riders', 'assignments.rider_id', 'riders.id')
    .select<OrderViewRow[]>(
      'orders.*', 'locations.name as location_name', 'locations.kind as location_kind',
      'assignments.rider_id', 'riders.name as rider_name',
    );
  if (actor.role === 'customer') orders.where('orders.customer_id', actor.id);
  if (actor.role === 'rider') orders.where('assignments.rider_id', actor.id);
  if (actor.role === 'shop') {
    orders.where('locations.kind', 'shop').where('locations.active',true).whereExists(
      db('location_memberships').select(db.raw('1')).whereRaw('location_memberships.location_id = orders.location_id')
        .where('user_id', actor.id).where('can_pack',true),
    );
  }
  return orders;
}

function summary(order: OrderViewRow, actor: Actor) {
  const showRider = actor.role === 'admin';
  return {
    id: order.id, status: order.status, cashStatus: order.cash_status, currency: 'LKR',
    location: { id: order.location_id, kind: order.location_kind, name: order.location_name },
    deliveryArea: order.delivery_area_name, subtotalMinor: Number(order.subtotal_minor), feeMinor: order.fee_minor,
    totalMinor: Number(order.total_minor), createdAt: order.created_at, updatedAt: order.updated_at,
    ...(showRider && { rider: order.rider_id && { id: order.rider_id, name: order.rider_name } }),
  };
}

async function details(db: Knex, actor: Actor, id: string) {
  const order = await scopedOrders(db, actor).where('orders.id', id).first();
  if (!order) missingOrder();
  const rows = await db<ItemRow>('order_items').where({ order_id: id }).orderBy('name').orderBy('product_id');
  const history = await db<EventRow>('order_events').where({ order_id: id }).orderBy('sequence').limit(250);
  const attempts = await db<DeliveryAttemptRow>('delivery_attempts').where({ order_id: id }).orderBy('attempt_number');
  const membership = actor.role==='shop' ? await db('location_memberships')
    .where({user_id:actor.id,location_id:order.location_id}).first('staff_role') : undefined;
  const ids = attempts.map(a=>a.id);
  const settlement = await db('delivery_settlements').where({order_id:id}).first();
  const results = await db('delivery_attempt_items').whereIn('attempt_id',ids);
  const attachments = actor.role === 'admin' ? await db('delivery_issue_attachments').whereIn('attempt_id',ids) : [];
  const showContact = actor.role === 'customer' || actor.role === 'admin'
    || (actor.role === 'rider' && !['delivered', 'cancelled', 'returned'].includes(order.status));
  return {
    ...summary(order, actor), pickupAddress: actor.role === 'customer' ? undefined : order.pickup_address,
    ...(actor.role==='shop' && {canCancel:membership?.staff_role==='manager' || membership?.staff_role==='owner'}),
    ...(showContact && { deliveryAddress: order.delivery_address, contactPhone: order.contact_phone }),
    items: rows.map((item) => ({
      productId: item.product_id, name: item.name, unit: item.unit, quantity: item.quantity, priceMinor: item.price_minor,
    })),
    history: history.map((event) => ({ action: event.action, status: event.status, at: event.created_at })),
    settlement: settlement && {collectedMinor:Number(settlement.collected_minor),creditMinor:Number(settlement.credit_minor),
      resolution:settlement.resolution,replacementId:settlement.replacement_id},
    deliveryAttempts: attempts.map(a=>({
      attemptNumber:a.attempt_number,outcome:a.outcome,at:a.created_at,
      items:results.filter(i=>i.attempt_id===a.id).map(i=>({productId:i.product_id,delivered:i.delivered_quantity,returned:i.returned_quantity})),
      ...((actor.role==='customer'||actor.role==='admin') && {recipientName:a.recipient_name}),
      ...(actor.role==='admin' && {notes:a.notes,failureReason:a.failure_reason,photoUrl:a.photo_url,signatureUrl:a.signature_url,
        latitude:a.latitude,longitude:a.longitude,attachments:attachments.filter(i=>i.attempt_id===a.id).map(i=>i.url)})
    })),
  };
}

export function orderRoutes(db: Knex, signedIn: RequestHandler) {
  const router = Router();

  router.post('/checkout/quote', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'customer');
    res.json({ quote: await checkoutQuote(db, quoteInput.parse(req.body), currentActor(res).id) });
  });

  router.post('/orders', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'customer');
    const result = await placeOrder(db, actor.id, idempotencyKey.parse(req.get('Idempotency-Key')), checkoutInput.parse(req.body));
    res.location(`/api/v1/orders/${result.id}`).status(result.created ? 201 : 200)
      .json({ order: await details(db, actor, result.id) });
  });

  const listOrders = (activeAssignments: boolean): RequestHandler => async (req, res) => {
    const actor = currentActor(res);
    const { status, locationId, page, limit } = orderQuery.parse(req.query);
    const query = scopedOrders(db, actor);
    if (status) query.where('orders.status', status);
    if (locationId) query.where('orders.location_id', locationId);
    if (activeAssignments) {
      requireRole(actor, 'rider');
      query.whereIn('orders.status', ['placed', 'packing', 'ready', 'picked_up', 'out_for_delivery', 'delivery_failed']);
    }
    const rows = await query.orderBy('orders.created_at', 'desc').orderBy('orders.id', 'desc')
      .limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows.map((row) => summary(row, actor)), page, limit));
  };
  router.get('/orders', signedIn, listOrders(false));
  router.get('/rider/assignments', signedIn, listOrders(true));

  router.get('/orders/:id', signedIn, async (req, res) => {
    res.json({ order: await details(db, currentActor(res), uuid.parse(req.params.id)) });
  });

  router.get('/admin/riders', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const { page, limit } = pagination.parse(req.query);
    const rows = await db('users').where({ role: 'rider', active: true }).select('id', 'name')
      .orderBy('name').orderBy('id').limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows, page, limit));
  });

  router.post('/orders/:id/assignment', signedIn, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { riderId, reason } = z.strictObject({ riderId: uuid, reason: z.string().trim().min(1).max(500) }).parse(req.body);
    const actor = currentActor(res);
    await performAction(db, actor, id, idempotencyKey.parse(req.get('Idempotency-Key')), { name: 'assign', riderId, reason });
    res.json({ order: await details(db, actor, id) });
  });

  router.post('/orders/:id/settlement',signedIn,async (req,res)=>{
    const actor = currentActor(res);
    requireRole(actor,'admin');
    const input = z.strictObject({resolution:z.enum(['credit','replacement']),restock:z.boolean(),reason:z.string().trim().min(1).max(500)}).parse(req.body);
    await resolveReturn(db,actor.id,uuid.parse(req.params.id),input);
    res.sendStatus(204);
  });

  router.post('/orders/:id/:action', signedIn, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const name = z.enum(orderActions).parse(req.params.action);
    const key = idempotencyKey.parse(req.get('Idempotency-Key'));
    const actor = currentActor(res);
    if (name === 'pickup') {
      const input = z.strictObject({otp:handoverCode}).parse(req.body ?? {});
      await performAction(db, actor, id, key, { name, ...input });
    } else if (name === 'deliver') {
      const {otp,...delivery} = z.looseObject({otp:handoverCode}).parse(req.body);
      const proof = z.strictObject({ cashCollected: z.literal(true), collectedMinor:z.number().int().nonnegative().optional(), recipientName: z.string().trim().min(1).max(160), notes: z.string().trim().max(1000).optional(), photoUrl: secureUrl.optional(), signatureUrl: secureUrl.optional(), latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional(), deliveredItems: z.array(z.strictObject({ productId: uuid, deliveredQuantity: z.number().int().min(0), returnedQuantity: z.number().int().min(0), reason: z.string().trim().max(500).optional() })).max(100).optional(), issueAttachments: z.array(z.strictObject({ url: secureUrl, type: z.enum(['photo', 'document', 'other']).optional() })).max(10).optional() }).parse(delivery);
      if ((proof.latitude === undefined) !== (proof.longitude === undefined)) {
        throw new HttpError(400,'GPS_PAIR','Supply both latitude and longitude.');
      }
      await performAction(db, actor, id, key, { name, ...proof, otp });
    } else if (name === 'fail-delivery') {
      const proof = z.strictObject({ reason: z.string().trim().min(1).max(500), notes: z.string().trim().max(1000).optional(), photoUrl: secureUrl.optional(), latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional(), issueAttachments: z.array(z.strictObject({ url: secureUrl, type: z.enum(['photo', 'document', 'other']).optional() })).max(10).optional() }).parse(req.body);
      if ((proof.latitude === undefined) !== (proof.longitude === undefined)) {
        throw new HttpError(400,'GPS_PAIR','Supply both latitude and longitude.');
      }
      await performAction(db, actor, id, key, { name, ...proof });
    } else if (name === 'confirm-return') {
      const { restock, reason } = z.strictObject({ restock: z.boolean(), reason: z.string().trim().min(1).max(500) }).parse(req.body);
      await performAction(db, actor, id, key, { name, restock, reason });
    } else if (name === 'retry-delivery') {
      const { reason } = z.strictObject({ reason: z.string().trim().min(1).max(500) }).parse(req.body);
      await performAction(db, actor, id, key, { name, reason });
    } else {
      emptyBody.parse(req.body);
      await performAction(db, actor, id, key, { name });
    }
    res.json({ order: await details(db, actor, id) });
  });

  return router;
}
