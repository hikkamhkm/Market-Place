import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { orderFixture } from './order-fixtures.mjs';

test('private photo review protects the shop boundary, checkout and approved version', async t => {
  const { request, origin, cleanup, db, locationId, manager, otherManager, admin, customer, areaId } =
    await orderFixture(t, 'shop');
  const media = await mkdtemp(join(tmpdir(), 'product-review-test-'));
  const previous = process.env.MEDIA_DIR;
  process.env.MEDIA_DIR = media;
  cleanup(async () => {
    if (previous === undefined) delete process.env.MEDIA_DIR;
    else process.env.MEDIA_DIR = previous;
    await rm(media, { recursive: true, force: true });
  });

  const path = '/staff/locations/' + locationId + '/products';
  const queue = '/catalog-review?locationId=' + locationId;
  const upload = (body, suffix = '', token = manager.token) => request(path + suffix, {
    method: 'POST', token, body, headers: { 'Content-Type': 'application/vnd.marketplace.photos+json' },
  });
  const decide = (id, status, reason = '', token = admin.token) =>
    request('/catalog-review/' + id + '/decision', { method: 'POST', token, body: { status, reason } });
  const image = async size => (await sharp({ create: { width: size, height: size, channels: 3, background: '#925512' } })
    .png().withMetadata().toBuffer()).toString('base64');
  const photo = await image(860);
  const details = { name: 'Brown rice', aliases: 'அரிசி, සහල්', description: 'Whole grain', unit: '2 kg', photos: [photo] };
  const draft = { ...details, priceMinor: 27000, onHand: 3 };
  assert.equal((await upload(draft, '', otherManager.token)).status, 404);
  assert.equal((await upload(draft, '', customer.token)).status, 403);
  assert.equal((await upload({ ...draft, photos: [] })).status, 400);
  assert.equal((await upload({ ...draft, photos: [photo, photo, photo] })).status, 400);
  assert.equal((await upload({ ...draft, photos: [await image(599)] })).status, 422);
  assert.equal((await upload({ ...draft, photos: [Buffer.from('bad image').toString('base64')] })).status, 422);
  assert.equal((await upload({ ...draft, photos: [Buffer.alloc(2097153).toString('base64')] })).status, 413);

  const created = await upload(draft);
  assert.equal(created.status, 201);
  const { reviewId, item: { id } } = created.data;
  cleanup(async () => {
    await db('inventory_events').where({ product_id: id }).delete();
    await db('location_products').where({ product_id: id }).delete();
    await db('products').where({ id }).delete();
  });
  const revise = body => upload(body, '/' + id + '/revisions');
  const visible = async () => (await request('/locations/' + locationId + '/products')).data.items.find(p => p.id === id);
  const reactivate = () => request(path + '/' + id, { method: 'PATCH', token: manager.token, body: { active: true } });
  const quote = () => request('/checkout/quote', { method: 'POST', token: customer.token,
    body: { locationId, areaId, items: [{ productId: id, quantity: 1 }] } });
  const base = origin + '/api/v1';
  const preview = base + '/catalog-review/' + reviewId + '/photos/1';
  const main = base + '/product-photos/' + reviewId + '/1';
  assert.equal(await visible(), undefined);
  assert.equal((await reactivate()).status, 409);
  assert.equal((await quote()).status, 409);
  assert.equal((await revise(details)).status, 409);
  assert.equal((await request(queue, { token: manager.token })).data.items[0].id, reviewId);
  assert.equal((await request(queue, { token: otherManager.token })).status, 404);
  assert.equal((await fetch(main)).status, 404);
  assert.equal((await fetch(preview)).status, 401);
  assert.equal((await fetch(preview, { headers: { Authorization: 'Bearer ' + otherManager.token } })).status, 404);
  const review = await fetch(preview, { headers: { Authorization: 'Bearer ' + admin.token } });
  assert.equal(review.status, 200);
  const binary = Buffer.from(await review.arrayBuffer());
  assert.ok(binary.length <= 300000);
  const metadata = await sharp(binary).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, 800);
  assert.equal(metadata.height, 800);
  assert.equal(metadata.exif, undefined);
  assert.equal((await decide(reviewId, 'approved', '', manager.token)).status, 403);
  assert.equal((await decide(reviewId, 'rejected')).status, 400);
  assert.equal((await decide(reviewId, 'approved')).status, 204);
  assert.equal((await decide(reviewId, 'approved')).status, 409);
  assert.equal((await quote()).status, 200);
  assert.equal((await visible()).imageUrl, '/api/v1/product-photos/' + reviewId + '/1');
  assert.equal((await fetch(main)).status, 200);
  const result = await request('/locations/' + locationId + '/products?q=' + encodeURIComponent('සහල්'));
  assert.equal(result.data.items[0].id, id);

  const replacement = { ...details, name: 'Red rice', photos: [photo, photo] };
  for (const status of ['changes_requested', 'rejected', 'approved']) {
    const revision = await revise(replacement);
    assert.equal(revision.status, 201);
    assert.equal((await visible()).name, details.name);
    assert.equal((await fetch(main)).status, 200);
    const version = revision.data.reviewId;
    assert.equal((await decide(version, status, 'Review complete')).status, 204);
    if (status !== 'approved') continue;
    assert.equal((await visible()).imageUrls.length, 2);
    assert.equal((await visible()).name, replacement.name);
    assert.equal((await fetch(main)).status, 404);
    assert.equal((await decide(version, 'suspended', 'Label mismatch')).status, 204);
    assert.equal(await visible(), undefined);
    assert.equal((await quote()).status, 409);
    assert.equal((await reactivate()).status, 409);
  }
  assert.ok(await db('notifications').where({ user_id: manager.id }).where('message','like', '%Label mismatch%').first());
  assert.ok(await db('admin_audit_events').where({ actor_id: admin.id, entity_id: id, action: 'product_suspended' }).first());
});
