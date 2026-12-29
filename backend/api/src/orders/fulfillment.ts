import { earn } from '../vendors/finance.js';
import { transitionTracking, notifyShop } from './tracking.js';
import { notify, openIssue } from '../admin/access.js';
import crypto from 'node:crypto';
import type { OrderAction, OrderStatus } from '@grocery/shared';
import type { Knex } from 'knex';
import { managesLocation, type InventoryRow, type LocationRow } from '../catalog/catalog.js';
import { HttpError } from '../http.js';
import { requireRole, type Actor } from '../identity/identity.js';
import { retryDeadlock } from './checkout.js';
import { fingerprint, transitions, type AssignmentRow, type EventRow, type ItemRow, type OrderRow } from './model.js';
import { recordAdminAudit } from '../admin/controls.js';

type DeliveryItem = { productId: string; deliveredQuantity: number; returnedQuantity: number; reason?: string };
type DeliveryProof = { recipientName?: string; notes?: string; photoUrl?: string; signatureUrl?: string; latitude?: number; longitude?: number; deliveredItems?: DeliveryItem[]; issueAttachments?: { url: string; type?: 'photo' | 'document' | 'other' }[] };
type Action = { name: 'assign'; riderId: string; reason: string }
  | ({ name: 'deliver'; cashCollected: true; collectedMinor?: number; otp?:string } & DeliveryProof)
  | ({ name: 'fail-delivery'; reason: string } & DeliveryProof)
  | { name: 'confirm-return'; restock: boolean; reason: string }
  | { name: 'pickup'; otp?:string }
  | { name: Exclude<OrderAction, 'pickup' | 'deliver' | 'confirm-return' | 'retry-delivery' | 'fail-delivery'>; reason?: string }
  | { name: 'retry-delivery'; reason: string };

const dispatchableStatuses: OrderStatus[] = ['placed', 'packing', 'ready', 'delivery_failed'];

export function missingOrder(): never {
  throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
}

async function authorizeAction(db: Knex, actor: Actor, order: OrderRow, assignment: AssignmentRow | undefined, action: Action) {
  if (action.name === 'assign' || action.name === 'retry-delivery' || action.name === 'confirm-return') {
    requireRole(actor, 'admin');
    return;
  }
  if (action.name === 'pickup' || action.name === 'deliver' || action.name === 'fail-delivery') {
    requireRole(actor, 'rider');
    if (assignment?.rider_id !== actor.id) missingOrder();
    return;
  }
  if (action.name === 'cancel' && actor.role === 'customer') {
    if (order.customer_id !== actor.id) missingOrder();
    return;
  }
  requireRole(actor, 'admin', 'shop');
  if (action.name === 'cancel' && actor.role === 'admin') return;
  const location = await db<LocationRow>('locations').where({ id: order.location_id }).first();
  if (!location || !(await managesLocation(db, actor, location, action.name==='cancel'?'cancel':'pack'))) missingOrder();
}

async function changeStock(tx: Knex.Transaction, orderId: string, action: Action) {
  const consumes = action.name === 'pickup';
  const releases = action.name === 'cancel';
  const returns = action.name === 'confirm-return' && action.restock;
  if (!consumes && !releases && !returns) return;

  const lines = await tx<ItemRow>('order_items').where({ order_id: orderId }).orderBy('product_id');
  for (const line of lines) {
    const key = { location_id: line.location_id, product_id: line.product_id };
    const row = await tx<InventoryRow>('location_products').where(key).forUpdate().first();
    if (!row) throw new Error('Order inventory relationship missing.');
    const onHand = row.on_hand + (returns ? line.quantity : consumes ? -line.quantity : 0);
    const reserved = row.reserved - (consumes || releases ? line.quantity : 0);
    if (reserved < 0 || onHand < reserved || onHand > 1_000_000) {
      throw new HttpError(409, 'STOCK_CONFLICT', 'The inventory balance needs review before this action.');
    }
    await tx('location_products').where(key).update({ on_hand: onHand, reserved });
  }
}

export async function performAction(db: Knex, actor: Actor, id: string, key: string, action: Action) {
  const requestHash = fingerprint(action);
  const failure = await retryDeadlock(() => db.transaction(async (tx) => {
    const order = await tx<OrderRow>('orders').where({ id }).forUpdate().first();
    if (!order) missingOrder();
    const assignment = await tx<AssignmentRow>('delivery_assignments').where({ order_id: id }).first();
    await authorizeAction(tx, actor, order, assignment, action);

    const existing = await tx<EventRow>('order_events').where({ order_id: id, actor_id: actor.id, action_key: key }).first();
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'This action key already belongs to a different request.');
      }
      return;
    }

    let relatedUserId: string | undefined;
    let status = order.status;
    if (action.name === 'assign') {
      if (!dispatchableStatuses.includes(order.status)) {
        throw new HttpError(409, 'INVALID_TRANSITION', 'A rider cannot be assigned at this stage.');
      }
      const rider = await tx('users').where({ id: action.riderId, role: 'rider', active: true }).first();
      if (!rider) throw new HttpError(422, 'RIDER_UNAVAILABLE', 'Choose an active rider.');
      const values = { rider_id: action.riderId, assigned_by: actor.id, assigned_at: new Date() };
      if (assignment) await tx('delivery_assignments').where({ order_id: id }).update(values);
      else await tx('delivery_assignments').insert({ order_id: id, ...values });
      relatedUserId = action.riderId;
    } else {
      const transition = transitions[action.name];
      if (!(transition.from as OrderStatus[]).includes(order.status)) {
        throw new HttpError(409, 'INVALID_TRANSITION', 'This action is unavailable at the current order stage.');
      }
      if (action.name === 'retry-delivery' && (!assignment || !(await tx('users').where({ id: assignment.rider_id, role: 'rider', active: true }).first()))) {
        throw new HttpError(409, 'RIDER_REQUIRED', 'Assign an active rider before retrying delivery.');
      }
      if (action.name === 'retry-delivery') {
        const failed = await tx('delivery_attempts').where({order_id:id,outcome:'failed'}).count('* as n').first();
        if (Number(failed?.n) >= 2) throw new HttpError(409,'RETRY_LIMIT','Two attempts failed. Review and confirm return.');
      }
      const denied = await transitionTracking(tx, order, actor, action.name, 'otp' in action ? action.otp : undefined);
      if (denied) return denied;
      await changeStock(tx, id, action);
      status = transition.to;
    }
    if ((action.name === 'deliver' || action.name === 'fail-delivery')) {
      const attempt = await tx('delivery_attempts').where({ order_id: id }).count<{ count: number | string }[]>({ count: '*' }).first();
      const attemptId = crypto.randomUUID();
      await tx('delivery_attempts').insert({ id: attemptId, order_id: id, rider_id: actor.id, attempt_number: Number(attempt?.count ?? 0) + 1, outcome: action.name === 'deliver' ? 'delivered' : 'failed', recipient_name: action.recipientName ?? null, notes: action.notes ?? null, failure_reason: action.name === 'fail-delivery' ? action.reason : null, photo_url: action.photoUrl ?? null, signature_url: action.signatureUrl ?? null, latitude: action.latitude ?? null, longitude: action.longitude ?? null });
      if (action.name === 'deliver') {
        const lines = await tx<ItemRow>('order_items').where({order_id:id});
        const results = action.deliveredItems ?? lines.map(line => ({
          productId:line.product_id, deliveredQuantity:line.quantity, returnedQuantity:0, reason:undefined
        }));
        const invalid = () => new HttpError(422,'INVALID_DELIVERY_QUANTITY','Account for each item exactly once. Report failure if nothing was delivered.');
        if (results.length !== lines.length || new Set(results.map(i=>i.productId)).size !== lines.length
          || !results.some(i=>i.deliveredQuantity>0)) throw invalid();
        let credit = 0;
        for (const item of results) {
          const line = lines.find(entry=>entry.product_id===item.productId);
          if (!line || item.deliveredQuantity + item.returnedQuantity !== line.quantity) throw invalid();
          credit += line.price_minor * item.returnedQuantity;
          await tx('delivery_attempt_items').insert({id:crypto.randomUUID(),attempt_id:attemptId,product_id:item.productId,
            ordered_quantity:line.quantity,delivered_quantity:item.deliveredQuantity,returned_quantity:item.returnedQuantity,reason:item.reason ?? null});
        }
        const expected = Number(order.total_minor) - credit;
        if (action.collectedMinor !== undefined && action.collectedMinor !== expected) {
          throw new HttpError(422,'CASH_MISMATCH','Cash must match delivered items plus the delivery fee.');
        }
        const partial = results.some(item=>item.returnedQuantity>0);
        if (partial && action.collectedMinor === undefined) throw new HttpError(422,'CASH_REQUIRED','Confirm the adjusted cash amount.');
        await earn(tx,order,credit);
        await tx('delivery_settlements').insert({order_id:id,credit_minor:credit,collected_minor:expected,resolution:partial?'pending':'full'});
        if (partial) await openIssue(tx,actor.id,'order',id,'Partial return','Inspect returned stock and confirm a deduction or replacement.');
      } else if (Number(attempt?.count) >= 1) {
        await openIssue(tx,actor.id,'order',id,'Retry limit reached','Two deliveries failed. Review the return.');
      }
      for (const item of action.issueAttachments ?? []) await tx('delivery_issue_attachments').insert({ id: crypto.randomUUID(), attempt_id: attemptId, url: item.url, attachment_type: item.type ?? 'photo' });
    }
    await notify(tx, order.customer_id, 'Order #' + id.slice(0,8) + ' - ' +
      (action.name === 'assign' ? 'rider assigned' : status.replaceAll('_',' ')));
    if (action.name === 'assign') await notify(tx,action.riderId,'New assignment #' + id.slice(0,8));
    if (action.name !== 'pickup') await notifyShop(tx,order,
      action.name === 'assign' ? 'Rider assigned.' : status.replaceAll('_',' '));
    const cashStatus = status === 'delivered' ? 'collected'
      : status === 'cancelled' || status === 'returned' ? 'void' : order.cash_status;
    await tx('orders').where({ id }).update({ status, cash_status: cashStatus, updated_at: new Date() });
    await tx('order_events').insert({
      order_id: id, actor_id: actor.id, action: action.name, status,
      action_key: key, request_hash: requestHash, related_user_id: relatedUserId ?? null,
      restocked: action.name === 'confirm-return' ? action.restock : null,
    });
    if (actor.role === 'admin') {
      await recordAdminAudit(tx, actor.id, { action: `order_${action.name}`, entityType: 'order', entityId: id, reason: 'reason' in action ? action.reason : undefined, details: action });
    }
    if (action.name === 'cancel' && actor.role === 'shop') {
      const totals = await tx('orders as o').leftJoin('order_events as e',function(){
        this.on('o.id','e.order_id').andOnVal('e.action','=','cancel');
      }).leftJoin('users as u','u.id','e.actor_id').where('o.location_id',order.location_id)
        .where('o.created_at','>=',new Date(Date.now()-30*86400000))
        .select(tx.raw("COUNT(*) AS total, SUM(IF(u.role='shop',1,0)) AS cancelled")).first();
      const rate = Number(totals.cancelled) / Number(totals.total);
      if (rate >= 0.05) await notify(tx,actor.id,'Vendor cancellation warning. Review your 30-day performance.');
      if (rate >= 0.1) await openIssue(tx,actor.id,'shop',order.location_id,'Vendor cancellation review','At least 10% of orders cancelled by vendor in 30 days.');
    }
  }));
  if (failure) throw failure;
}
