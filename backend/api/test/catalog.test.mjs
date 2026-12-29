import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { integration, fixtureActor } from './support.mjs';

test('catalog separates location prices, public availability, and private inventory write access', async (t) => {
  const context = await integration(t);
  const { db, request, cleanup } = context;
  const admin = await fixtureActor(context, 'admin');
  const shop = await fixtureActor(context, 'shop');
  const otherShop = await fixtureActor(context, 'shop');
  const prefix = randomUUID();
  const location = { id: randomUUID(), kind: 'warehouse', name: prefix, pickup_address: 'Warehouse address' };
  await db('locations').insert(location);
  cleanup(() => db('locations').where({ id: location.id }).delete());

  const created = await request('/admin/shops', { method: 'POST', token: admin.token, body: {
    name: `${prefix} Shop`, pickupAddress: 'Shop address', shopEmail: shop.email,
  } });
  assert.equal(created.status, 201);
  const shopId = created.data.location.id;
  cleanup(async () => {
    await db('location_memberships').where({ location_id: shopId }).delete();
    await db('locations').where({ id: shopId }).delete();
  });

  const stockPath = (id) => `/staff/locations/${id}/products`;
  const draft = { name: `அரிசி ${prefix}`, unit: '1 kg', priceMinor: 22000, onHand: 3 };
  const media = await mkdtemp(join(tmpdir(), 'catalog-test-'));
  const previous = process.env.MEDIA_DIR;
  process.env.MEDIA_DIR = media;
  cleanup(async () => {
    if (previous === undefined) delete process.env.MEDIA_DIR;
    else process.env.MEDIA_DIR = previous;
    await rm(media, { recursive: true, force: true });
  });
  const photo = await sharp({ create: { width: 600, height: 600, channels: 3, background: 'white' } }).jpeg().toBuffer();
  const warehouse = await request(stockPath(location.id), { method: 'POST', token: admin.token,
    body: { ...draft, photos: [photo.toString('base64')] }, headers: { 'Content-Type': 'application/vnd.marketplace.photos+json' } });
  assert.equal(warehouse.status, 201);
  const sku = warehouse.data.item.id;
  cleanup(async () => {
    await db('inventory_events').where({ product_id: sku }).delete();
    await db('location_products').where({ product_id: sku }).delete();
    await db('products').where({ id: sku }).delete();
  });
  assert.equal((await request('/catalog-review/' + warehouse.data.reviewId + '/decision', {
    method: 'POST', token: admin.token, body: { status: 'approved' },
  })).status, 204);
  await db('location_products').insert({ location_id: shopId, product_id: sku, price_minor: 24500, on_hand: 2, reserved: 1 });

  const publicView = await request(`/locations/${shopId}/products?q=${encodeURIComponent('அரிசி')}`);
  assert.equal(publicView.status, 200);
  assert.deepEqual(publicView.data.items, [{ id: sku, name: draft.name, unit: '1 kg', priceMinor: 24500, available: 1 }]);
  assert.equal((await request(stockPath(shopId), { token: otherShop.token })).status, 404);
  assert.equal((await request(stockPath(location.id), { token: shop.token })).status, 404);
  assert.equal((await request(stockPath(shopId), { token: shop.token })).data.items[0].reserved, 1);
  assert.equal((await request(stockPath(shopId), { token: admin.token })).status, 404);

  const listing = `${stockPath(shopId)}/${sku}`;
  assert.equal((await request(listing, { method: 'PATCH', token: shop.token, body: { stockDelta: -2 } })).status, 409);
  const edit = await request(listing, { method: 'PATCH', token: shop.token, body: { stockDelta: -1, active: false } });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.item.available, 0);
  assert.equal((await request(`/locations/${shopId}/products`)).data.items.length, 0);
  assert.equal((await db('inventory_events').where({ actor_id: shop.id, product_id: sku }).first()).stock_delta, -1);

  const area = await request('/admin/delivery-areas', { method: 'POST', token: admin.token, body: { name: prefix, feeMinor: 15000 } });
  assert.equal(area.status, 201);
  cleanup(() => db('delivery_areas').where({ id: area.data.area.id }).delete());
  assert.equal((await request('/delivery-areas')).data.items.some((item) => item.id === area.data.area.id), true);
  assert.equal((await request(`/admin/delivery-areas/${area.data.area.id}`, { method: 'PATCH', token: admin.token, body: { active: false } })).status, 204);
  assert.equal((await request('/delivery-areas')).data.items.some((item) => item.id === area.data.area.id), false);
});
