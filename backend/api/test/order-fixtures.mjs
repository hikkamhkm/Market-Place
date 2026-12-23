import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { integration, fixtureActor } from './support.mjs';

export async function orderFixture(t, kind = 'warehouse', stock = 2, options) {
  const context = await integration(t, options);
  const { db, request, cleanup } = context;
  const [customer, otherCustomer, admin, rider, otherRider, manager, otherManager] = await Promise.all(
    ['customer', 'customer', 'admin', 'rider', 'rider', 'shop', 'shop'].map((role) => fixtureActor(context, role)),
  );

  const locationId = randomUUID();
  const productId = randomUUID();
  const areaId = randomUUID();
  await db('locations').insert({ id: locationId, kind, name: `Test ${kind}`, pickup_address: 'Test pickup' });
  cleanup(async () => {
    const orders = db('orders').where({ location_id: locationId }).select('id');
    const attempts = db('delivery_attempts').whereIn('order_id',orders.clone()).select('id');
    for (const table of ['delivery_attempt_items','delivery_issue_attachments']) {
      await db(table).whereIn('attempt_id',attempts.clone()).delete();
    }
    await db('delivery_attempts').whereIn('order_id',orders.clone()).delete();
    for (const table of ['order_events', 'delivery_assignments', 'order_items']) {
      await db(table).whereIn('order_id', orders.clone()).delete();
    }
    const payouts = db('vendor_payouts').where({location_id:locationId}).select('id');
    await db('payout_events').whereIn('payout_id',payouts.clone()).delete();
    await db('payout_items').whereIn('payout_id',payouts.clone()).delete();
    await db('commission_adjustments').whereIn('order_id',orders.clone()).delete();
    for (const table of ['vendor_earnings','vendor_payouts','commission_rules','payout_accounts']) {
      await db(table).where({location_id:locationId}).delete();
    }
    await db('orders').where({ location_id: locationId }).delete();
    await db('inventory_events').where({ location_id: locationId }).delete();
    await db('location_products').where({ location_id: locationId }).delete();
    await db('location_memberships').where({ location_id: locationId }).delete();
    await db('locations').where({ id: locationId }).delete();
    await db('products').where({ id: productId }).delete();
    await db('delivery_areas').where({ id: areaId }).delete();
  });
  await db('products').insert({ id: productId, name: 'Test rice', unit: '1 kg' });
  await db('location_products').insert({ location_id: locationId, product_id: productId, price_minor: 21000, on_hand: stock });
  await db('delivery_areas').insert({ id: areaId, name: areaId, fee_minor: 12500 });
  if (kind === 'shop') await db('location_memberships').insert({ location_id: locationId, user_id: manager.id });

  const stockRow = () => db('location_products').where({ location_id: locationId, product_id: productId }).first();
  async function quote(actor = customer) {
    const draft = { locationId, areaId, items: [{ productId, quantity: 1 }] };
    const response = await request('/checkout/quote', { method: 'POST', token: actor.token, body: draft });
    assert.equal(response.status, 200);
    return { ...draft, quoteVersion: response.data.quote.quoteVersion, deliveryAddress: 'Private delivery address', contactPhone: '+94701234567' };
  }
  const place = (body, actor = customer, key = randomUUID()) =>
    request('/orders', { method: 'POST', token: actor.token, body, headers: { 'Idempotency-Key': key } });
  const action = (id, name, actor, body = {}, key = randomUUID()) =>
    request(`/orders/${id}/${name}`, { method: 'POST', token: actor.token, body, headers: { 'Idempotency-Key': key } });

  return { ...context, customer, otherCustomer, admin, rider, otherRider, manager, otherManager, locationId,
    productId, areaId, stockRow, quote, place, action };
}
