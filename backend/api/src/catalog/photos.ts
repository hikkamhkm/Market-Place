import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json, Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import sharp from 'sharp';
import { z } from 'zod';
import { notify } from '../admin/access.js';
import { recordAdminAudit } from '../admin/controls.js';
import { HttpError } from '../http.js';
import { currentActor, requireRole, type Actor } from '../identity/identity.js';
import { managedLocation, pageResult, pagination, publicPhotoUrls, uuid } from './catalog.js';

const maxInput = 2 * 1024 * 1024;
const photo = z.string().min(1).max(4 * Math.ceil(maxInput / 3));
const details = z.strictObject({
  name: z.string().trim().min(1).max(160),
  unit: z.string().trim().min(1).max(40),
  description: z.string().trim().max(1000).default(''),
  categoryId: uuid.nullish(),
  aliases: z.string().trim().max(500).default(''),
  photos: z.array(photo).min(1).max(2),
});
const creation = details.extend({
  priceMinor: z.number().int().min(1).max(10_000_000),
  onHand: z.number().int().min(0).max(1_000_000),
});
const decision = z.strictObject({
  status: z.enum(['approved', 'rejected', 'changes_requested', 'suspended']),
  reason: z.string().trim().max(500).default(''),
});
const filters = pagination.extend({
  status: z.enum(['pending', 'approved', 'rejected', 'changes_requested', 'suspended', 'superseded']).optional(),
  locationId: uuid.optional(),
  productId: uuid.optional(),
});

function directory() {
  const base = process.env.MEDIA_DIR || (process.env.NODE_ENV === 'test' ? tmpdir() :
    process.env.NODE_ENV === 'production' ? undefined : join(process.cwd(), '.local', 'media'));
  if (!base) throw new HttpError(503, 'MEDIA_UNAVAILABLE', 'Product photo storage is not configured.');
  return join(base, 'product-photos');
}

function pathFor(id: string, slot: number) {
  return join(directory(), uuid.parse(id) + '-' + z.number().int().min(1).max(2).parse(slot) + '.webp');
}

async function encodePhoto(encoded: string) {
  const input = Buffer.from(encoded, 'base64');
  if (input.length > maxInput) throw new HttpError(413, 'PHOTO_TOO_LARGE', 'Each file must be 2 MB or smaller.');
  if (!input.length || input.toString('base64') !== encoded) {
    throw new HttpError(400, 'INVALID_PHOTO', 'Invalid photo data.');
  }
  try {
    const source = sharp(input, { limitInputPixels: 24_000_000, failOn: 'warning' });
    const { format, width, height, pages } = await source.metadata();
    if (!['jpeg', 'png', 'webp'].includes(format) || (pages ?? 1) !== 1 || width < 600 || height < 600) {
      throw new HttpError(422, 'INVALID_PHOTO', 'Use a still JPEG, PNG or WebP photo at least 600 × 600 pixels.');
    }
    const pixels = await source.rotate().resize(800, 800, { fit: 'contain', background: '#fff' })
      .removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    for (const quality of [85, 72, 58, 42, 25]) {
      const data = await sharp(pixels.data, { raw: pixels.info }).webp({ quality }).toBuffer();
      if (data.length <= 300_000) return data;
    }
    throw new HttpError(422, 'PHOTO_TOO_COMPLEX', 'Choose a simpler image that can fit within 300 KB.');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(422, 'INVALID_PHOTO', 'The uploaded image could not be decoded.');
  }
}

async function storedPhoto(id: string, slot: number) {
  try {
    return await readFile(pathFor(id, slot));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new HttpError(404, 'PHOTO_NOT_FOUND', 'Photo not found.');
  }
}

export async function publishedPhotos(db: Knex, locationId: string, productId: string): Promise<string[]> {
  const review = await published(db).where({ 'r.location_id': locationId, 'r.product_id': productId })
    .first('r.id', 'r.photo_count');
  return review ? publicPhotoUrls(review.id, review.photo_count) : [];
}

function published(db: Knex) {
  return db('product_reviews as r').join('locations as l', 'l.id', 'r.location_id')
    .join('location_products as s', function () {
      this.on('s.location_id', 'r.location_id').andOn('s.product_id', 'r.product_id');
    }).where({ 'r.status': 'approved', 'l.active': true, 's.active': true });
}

async function owner(db: Knex, actor: Actor, locationId: string) {
  const location = await managedLocation(db, actor, locationId);
  if (!location.active || (actor.role === 'shop' && !await db('location_memberships')
    .where({ location_id: location.id, user_id: actor.id, staff_role: 'owner', can_inventory: true }).first())) {
    throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Location not found.');
  }
  return location;
}

async function validateCategory(db: Knex, id?: string | null) {
  if (id && !await db('categories').where({ id, active: true }).forShare().first()) {
    throw new HttpError(422, 'INVALID_CATEGORY', 'Choose an active category.');
  }
}

// The product row can be shared by several shops in older catalogs. Never rename another shop's SKU.
async function checkIdentity(db: Knex, productId: string, name: string, unit: string) {
  const product = await db('products').where({ id: productId }).forUpdate().first();
  if ((name !== product.name || unit !== product.unit) &&
      (await db('location_products').where({ product_id: productId }).limit(2)).length > 1) {
    throw new HttpError(409, 'SHARED_PRODUCT', 'Shared products must keep their original name and unit.');
  }
}

async function submit(db: Knex, actor: Actor, locationId: string, productId: string | undefined, body: unknown) {
  const initial = productId ? null : creation.parse(body);
  const input = initial ?? details.parse(body);
  const key = { location_id: locationId, product_id: productId ?? randomUUID() };
  const id = randomUUID();
  const files: string[] = [];
  try {
    await mkdir(directory(), { recursive: true, mode: 0o700 });
    for (const photo of input.photos) {
      const path = pathFor(id, files.length + 1);
      await writeFile(path, await encodePhoto(photo), { flag: 'wx', mode: 0o600 });
      files.push(path);
    }
    await db.transaction(async tx => {
      const location = await owner(tx, actor, locationId);
      await validateCategory(tx, input.categoryId);
      if (initial) {
        await tx('products').insert({ id: key.product_id, name: input.name, unit: input.unit });
        await tx('location_products').insert({ ...key, price_minor: initial.priceMinor, on_hand: initial.onHand,
          active: false, review_blocked: true });
        await tx('inventory_events').insert({ id: randomUUID(), ...key, actor_id: actor.id, event_type: 'created',
          stock_delta: initial.onHand, price_minor: initial.priceMinor, active: false });
      } else {
        const stock = await tx('location_products').where(key).forUpdate().first();
        if (!stock) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
        if (await tx('product_reviews').where({ ...key, status: 'pending' }).forUpdate().first()) {
          throw new HttpError(409, 'PENDING_REVIEW', 'A revision is already awaiting review.');
        }
        await checkIdentity(tx, key.product_id, input.name, input.unit);
      }
      await tx('product_reviews').insert({ id, ...key, submitted_by: actor.id, name: input.name, unit: input.unit,
        description: input.description, category_id: input.categoryId ?? null, aliases: input.aliases,
        photo_count: files.length });
      if (actor.role === 'admin') await recordAdminAudit(tx, actor.id, { action: 'product_submitted',
        entityType: 'product', entityId: key.product_id, details: { locationId, reviewId: id } });
      const reviewers = await tx('users as u').leftJoin('admin_permissions as p', 'p.user_id', 'u.id')
        .where({ 'u.role': 'admin', 'u.active': true })
        .where(q => q.whereNull('p.scope').orWhereIn('p.scope', ['platform', 'catalog'])).pluck('u.id');
      for (const user of reviewers) await notify(tx, user, location.name + ' submitted ' + input.name + ' for product review.');
    });
  } catch (error) {
    await Promise.allSettled(files.map(path => unlink(path)));
    throw error;
  }
  return { reviewId: id, status: 'pending', item: { id: key.product_id, name: input.name, unit: input.unit } };
}

async function decide(db: Knex, actor: Actor, id: string, input: z.infer<typeof decision>) {
  const { status, reason } = input;
  if (status !== 'approved' && !reason) throw new HttpError(400, 'REASON_REQUIRED', 'Explain the decision to the owner.');
  const review = await db('product_reviews').where({ id }).first();
  if (!review) throw new HttpError(404, 'REVIEW_NOT_FOUND', 'Review not found.');
  const key = { location_id: review.location_id, product_id: review.product_id };
  const suspending = status === 'suspended';
  if (status === 'approved') {
    for (let slot = 1; slot <= review.photo_count; slot++) await storedPhoto(id, slot);
  }
  await db.transaction(async tx => {
    const location = await tx('locations').where({ id: key.location_id }).forShare().first();
    const stock = await tx('location_products').where(key).forUpdate().first();
    const current = await tx('product_reviews').where({ id }).forUpdate().first();
    if (!stock || current?.status !== (suspending ? 'approved' : 'pending')) {
      throw new HttpError(409, 'REVIEW_CHANGED', 'This version has already been reviewed. Refresh the list.');
    }
    if (status === 'approved') {
      if (!location.active) throw new HttpError(409, 'LOCATION_INACTIVE', 'This shop is inactive.');
      await validateCategory(tx, current.category_id);
      await checkIdentity(tx, key.product_id, current.name, current.unit);
      await tx('product_reviews').where({ ...key, status: 'approved' }).update({ status: 'superseded' });
      await tx('products').where({ id: key.product_id }).update({ name: current.name, unit: current.unit });
    }
    if (suspending || (status === 'approved' && stock.review_blocked)) {
      await tx('location_products').where(key).update({ active: !suspending, review_blocked: suspending });
      await tx('inventory_events').insert({ ...key, id: randomUUID(), actor_id: actor.id, event_type: 'updated',
        price_minor: stock.price_minor, stock_delta: 0, active: !suspending });
    }
    await tx('product_reviews').where({ id }).update({ status, reviewed_by: actor.id,
      reviewed_at: new Date(), reason: reason || null });
    await recordAdminAudit(tx, actor.id, { action: 'product_' + status, entityType: 'product',
      entityId: key.product_id, reason: reason || undefined, details: { locationId: key.location_id, reviewId: id } });
    const owners = await tx('location_memberships').where({ location_id: key.location_id, staff_role: 'owner' }).pluck('user_id');
    const message = current.name + ' — ' + status.replaceAll('_', ' ') + (reason ? '. ' + reason : '');
    for (const user of new Set([...owners, current.submitted_by])) await notify(tx, user, message);
  });
}

export function photoRoutes(db: Knex, signedIn: RequestHandler) {
  const router = Router();
  // Restrict large bodies to authenticated owners without raising the API's global JSON limit.
  const parsePhotos = json({ type: 'application/vnd.marketplace.photos+json', limit: '5600kb', inflate: false });
  const uploading = new Set<string>();
  const gate: RequestHandler = async (req, res, next) => {
    const actor = currentActor(res);
    const location = await owner(db, actor, uuid.parse(req.params.id));
    if (req.params.productId && !await db('location_products')
      .where({ location_id: location.id, product_id: uuid.parse(req.params.productId) }).first()) {
      throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
    }
    if (uploading.has(actor.id) || uploading.size >= 4) {
      throw new HttpError(429, 'UPLOAD_BUSY', 'Another upload is in progress. Try again shortly.');
    }
    uploading.add(actor.id);
    res.once('close', () => uploading.delete(actor.id));
    next();
  };
  router.post('/staff/locations/:id/products', signedIn, gate, parsePhotos, async (req, res) => {
    res.status(201).json(await submit(db, currentActor(res), uuid.parse(req.params.id), undefined, req.body));
  });
  router.post('/staff/locations/:id/products/:productId/revisions', signedIn, gate, parsePhotos, async (req, res) => {
    res.status(201).json(await submit(db, currentActor(res), uuid.parse(req.params.id), uuid.parse(req.params.productId), req.body));
  });

  router.get('/catalog-review/locations', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'admin', 'shop');
    const { page, limit } = pagination.parse(req.query);
    const query = db('locations as l').where({ 'l.active': true }).select('l.id', 'l.name');
    if (actor.role === 'admin') query.where('l.kind', 'warehouse');
    else query.join('location_memberships as m', 'm.location_id', 'l.id')
      .where({ 'l.kind': 'shop', 'm.user_id': actor.id, 'm.staff_role': 'owner', 'm.can_inventory': true });
    const rows = await query.orderBy('l.name').orderBy('l.id').limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows, page, limit));
  });

  router.get('/catalog-review', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'shop', 'admin');
    const { locationId, productId, page, limit, status } = filters.parse(req.query);
    if (actor.role === 'shop') await owner(db, actor, uuid.parse(locationId));
    const query = db('product_reviews as r').join('locations as l', 'l.id', 'r.location_id')
      .join('products as p', 'p.id', 'r.product_id')
      .join('location_products as s', function () {
        this.on('r.product_id', 's.product_id').andOn('r.location_id', 's.location_id');
      })
      .leftJoin('categories as c', 'c.id', 'r.category_id')
      .leftJoin('product_reviews as live', function () {
        this.on('r.product_id', 'live.product_id').andOn('r.location_id', 'live.location_id')
          .andOnVal('live.status', 'approved');
      })
      .leftJoin('categories as previous', 'previous.id', 'live.category_id')
      .select('r.id', 'r.product_id as productId', 'r.location_id as locationId', 'l.name as location',
        'r.name', 'r.unit', 'r.description', 'r.aliases', 'r.category_id as categoryId', 'c.name as category',
        'r.photo_count as photoCount', 'r.status', 'r.reason', 'r.submitted_at as submittedAt',
        'r.reviewed_at as reviewedAt', 's.price_minor as priceMinor', 's.on_hand as onHand',
        'live.id as liveId', 'live.photo_count as livePhotos', 'p.name as liveName', 'p.unit as liveUnit',
        'live.description as liveDescription', 'live.aliases as liveAliases', 'previous.name as liveCategory');
    if (locationId) query.where('r.location_id', locationId);
    if (productId) query.where('r.product_id', productId);
    if (status) query.where('r.status', status);
    const rows = await query.orderBy('r.submitted_at', status === 'pending' ? 'asc' : 'desc')
      .orderBy('r.id').limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows, page, limit));
  });

  router.post('/catalog-review/:id/decision', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'admin');
    await decide(db, actor, uuid.parse(req.params.id), decision.parse(req.body));
    res.status(204).end();
  });

  const slot = z.coerce.number().int().min(1).max(2);
  router.get('/catalog-review/:id/photos/:slot', signedIn, async (req, res) => {
    const actor = currentActor(res);
    requireRole(actor, 'admin', 'shop');
    const id = uuid.parse(req.params.id);
    const n = slot.parse(req.params.slot);
    const row = await db('product_reviews').where({ id }).where('photo_count', '>=', n).first();
    if (!row) throw new HttpError(404, 'PHOTO_NOT_FOUND', 'Photo not found.');
    if (actor.role === 'shop') await owner(db, actor, row.location_id);
    res.type('image/webp').send(await storedPhoto(id, n));
  });

  router.get('/product-photos/:id/:slot', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const n = slot.parse(req.params.slot);
    if (!await published(db).where('r.id', id).where('r.photo_count', '>=', n).first('r.id')) {
      throw new HttpError(404, 'PHOTO_NOT_FOUND', 'Photo not found.');
    }
    res.type('image/webp').send(await storedPhoto(id, n));
  });
  return router;
}
