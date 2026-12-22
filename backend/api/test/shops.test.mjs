import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { orderFixture } from './order-fixtures.mjs';

test('shop order is packed only by its shop and drawn only from its inventory', async (t) => {
  const f = await orderFixture(t, 'shop');
  const { db, request, cleanup, customer, admin, manager, otherManager, rider,
    locationId, productId, areaId, stockRow, quote, place, action } = f;
  const warehouseId = randomUUID();
  const warehouseOnlyProduct = randomUUID();
  await db('locations').insert({ id: warehouseId, kind: 'warehouse', name: 'Other warehouse', pickup_address: 'Warehouse pickup' });
  cleanup(async () => {
    await db('location_products').where({ location_id: warehouseId }).delete();
    await db('locations').where({ id: warehouseId }).delete();
    await db('products').where({ id: warehouseOnlyProduct }).delete();
  });
  await db('products').insert({ id: warehouseOnlyProduct, name: 'Warehouse-only item', unit: '500 g' });
  await db('location_products').insert([
    { location_id: warehouseId, product_id: productId, price_minor: 19000, on_hand: 8 },
    { location_id: warehouseId, product_id: warehouseOnlyProduct, price_minor: 9900, on_hand: 8 },
  ]);

  const mixed = await request('/checkout/quote', { method: 'POST', token: customer.token, body: {
    locationId, areaId, items: [{ productId, quantity: 1 }, { productId: warehouseOnlyProduct, quantity: 1 }],
  } });
  assert.equal(mixed.status, 409);
  const placed = await place(await quote());
  assert.equal(placed.status, 201);
  const { id } = placed.data.order;
  assert.equal(placed.data.order.location.kind, 'shop');
  assert.equal((await stockRow()).reserved, 1);
  assert.equal((await db('location_products').where({ location_id: warehouseId, product_id: productId }).first()).reserved, 0);

  const queue = await request(`/orders?locationId=${locationId}`, { token: manager.token });
  assert.equal(queue.data.items[0].id, id);
  assert.equal((await request(`/orders?locationId=${locationId}`, { token: otherManager.token })).data.items.length, 0);
  const packing = await request(`/orders/${id}`, { token: manager.token });
  assert.equal(packing.status, 200);
  assert.equal(packing.data.order.deliveryAddress, undefined);
  assert.equal(packing.data.order.contactPhone, undefined);
  assert.equal((await action(id, 'start-packing', otherManager)).status, 404);
  assert.equal((await action(id, 'start-packing', admin)).status, 404);
  assert.equal((await action(id, 'assignment', manager, { riderId: rider.id, reason: 'Not an admin' })).status, 403);
  assert.equal((await action(id, 'start-packing', manager)).data.order.status, 'packing');
  assert.equal((await action(id, 'mark-ready', manager)).data.order.status, 'ready');
  assert.equal((await action(id, 'assignment', admin, { riderId: rider.id, reason: 'Dispatch approved' })).status, 200);
  assert.equal((await request(`/orders/${id}`, { token: rider.token })).data.order.pickupAddress, 'Test pickup');
  assert.equal((await action(id, 'pickup', rider)).status, 200);
  assert.equal((await action(id, 'deliver', rider, { cashCollected: true, recipientName:'Customer' })).data.order.status, 'delivered');
  assert.equal((await stockRow()).on_hand, 1);
  assert.equal((await db('location_products').where({ location_id: warehouseId, product_id: productId }).first()).on_hand, 8);
});
