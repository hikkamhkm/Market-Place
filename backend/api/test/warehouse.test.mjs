import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { orderFixture } from './order-fixtures.mjs';
import { cashReport } from '../../database/cash-report.mjs';

test('warehouse journey reserves once, packs, dispatches, handles pickup, and records cash delivery', async (t) => {
  const { db, request, customer, otherCustomer, admin, rider, otherRider, stockRow, quote, place, action } =
    await orderFixture(t, 'warehouse', 1);
  const draft = await quote();
  const key = randomUUID();
  const attempts = await Promise.all([place(draft, customer, key), place(draft, customer, key)]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 201]);
  const { id, totalMinor } = attempts[0].data.order;
  assert.equal(attempts[1].data.order.id, id);
  assert.equal(totalMinor, 33500);
  assert.equal((await stockRow()).reserved, 1);
  assert.equal((await place({ ...draft, deliveryAddress: 'New address' }, customer, key)).data.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await request(`/orders/${id}`, { token: otherCustomer.token })).status, 404);
  assert.equal((await action(id, 'mark-ready', admin)).status, 409);
  assert.equal((await action(id, 'start-packing', admin)).data.order.status, 'packing');
  assert.equal((await action(id, 'assignment', admin, { riderId: rider.id, reason: 'Initial dispatch' })).data.order.rider.id, rider.id);
  assert.equal((await action(id, 'mark-ready', admin)).data.order.status, 'ready');

  assert.equal((await request('/rider/assignments', { token: rider.token })).data.items.some((item) => item.id === id), true);
  assert.equal((await request(`/orders/${id}`, { token: otherRider.token })).status, 404);
  assert.equal((await action(id, 'pickup', otherRider)).status, 404);
  const pickupKey = randomUUID();
  assert.equal((await action(id, 'pickup', rider, {}, pickupKey)).data.order.status, 'out_for_delivery');
  assert.equal((await action(id, 'pickup', rider, {}, pickupKey)).status, 200);
  assert.equal((await stockRow()).on_hand, 0);
  assert.equal((await stockRow()).reserved, 0);
  assert.equal((await action(id, 'cancel', customer)).status, 409);
  assert.equal((await action(id, 'deliver', rider, { cashCollected: false })).status, 400);
  assert.equal((await action(id, 'deliver', rider, { cashCollected: true, recipientName:'Customer' })).data.order.cashStatus, 'collected');
  assert.equal((await request(`/orders/${id}`, { token: rider.token })).data.order.contactPhone, undefined);
  const tracking = await request(`/orders/${id}`, { token: customer.token });
  assert.equal(tracking.data.order.status, 'delivered');
  assert.equal(tracking.data.order.items[0].priceMinor, 21000);
  assert.equal((await db('order_events').where({ order_id: id, action: 'pickup' })).length, 1);
  const event = await db('order_events').where({ order_id: id, action: 'deliver' }).first('created_at');
  const end = new Date(event.created_at.getTime() + 1);
  const [collection] = await cashReport(db, event.created_at, end);
  assert.equal(collection.orderId, id);
  assert.equal(collection.riderId, rider.id);
  assert.equal(collection.locationKind, 'warehouse');
  assert.equal(collection.collectedMinor, String(totalMinor));
  assert.deepEqual(await cashReport(db, new Date(event.created_at.getTime() - 1), event.created_at), []);
});

test('concurrent customers cannot oversell and cancellation releases the reservation once', async (t) => {
  const { customer, otherCustomer, stockRow, quote, place, action } = await orderFixture(t, 'warehouse', 1);
  const draft = await quote();
  const otherDraft = await quote(otherCustomer);
  const attempts = await Promise.all([place(draft, customer), place(otherDraft, otherCustomer)]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
  const [first, second] = attempts;
  const placed = first.status === 201 ? first : second;
  const cancelledBy = first.status === 201 ? customer : otherCustomer;
  const cancelKey = randomUUID();
  assert.equal((await action(placed.data.order.id, 'cancel', cancelledBy, {}, cancelKey)).data.order.cashStatus, 'void');
  assert.equal((await action(placed.data.order.id, 'cancel', cancelledBy, {}, cancelKey)).status, 200);
  assert.equal((await stockRow()).reserved, 0);
  assert.equal((await stockRow()).on_hand, 1);
  assert.equal((await place(await quote())).status, 201);
});

test('warehouse checkout rejects a stale price and failed delivery restocks only after confirmed return', async (t) => {
  const { db, admin, rider, locationId, productId, stockRow, quote, place, action } = await orderFixture(t, 'warehouse', 1);
  const stale = await quote();
  await db('location_products').where({ location_id: locationId, product_id: productId }).update({ price_minor: 22000 });
  assert.equal((await place(stale)).data.error.code, 'QUOTE_CHANGED');
  const created = await place(await quote());
  assert.equal(created.status, 201);
  const id = created.data.order.id;
  for (const [name, actor, body] of [
    ['assignment', admin, { riderId: rider.id, reason: 'Dispatch approved' }], ['start-packing', admin], ['mark-ready', admin],
    ['pickup', rider], ['fail-delivery', rider, {reason:'Unavailable'}],
  ]) assert.equal((await action(id, name, actor, body)).status, 200);
  assert.equal((await stockRow()).on_hand, 0);
  assert.equal((await action(id, 'confirm-return', rider, { restock: true, reason: 'Not an admin' })).status, 403);
  assert.equal((await action(id, 'confirm-return', admin, { restock: true, reason: 'Items inspected' })).data.order.status, 'returned');
  assert.equal((await stockRow()).on_hand, 1);
});
