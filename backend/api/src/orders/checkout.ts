import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { type AreaRow, type InventoryRow, type LocationRow } from '../catalog/catalog.js';
import { HttpError } from '../http.js';
import { fingerprint, type CheckoutInput, type ItemRow, type OrderRow, type QuoteInput } from './model.js';

export async function retryDeadlock<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if ((error as { code?: string }).code !== 'ER_LOCK_DEADLOCK') throw error;
      if (attempt >= 2) throw new HttpError(503, 'RETRY_LATER', 'The order is busy. Retry the same request.');
      await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1) + Math.random() * 30));
    }
  }
}

async function priceCart(db: Knex, input: QuoteInput, lock: boolean) {
  const locationQuery = db<LocationRow>('locations').where({ id: input.locationId, active: true });
  const areaQuery = db<AreaRow>('delivery_areas').where({ id: input.areaId, active: true });
  if (lock) {
    locationQuery.forShare();
    areaQuery.forShare();
  }
  const location = await locationQuery.first();
  if (!location) throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Location not found.');
  const area = await areaQuery.first();
  if (!area) throw new HttpError(422, 'AREA_UNAVAILABLE', 'Delivery is unavailable in this area.');

  const catalog = await db<{ id: string; name: string; unit: string }>('products')
    .whereIn('id', input.items.map(({ productId }) => productId));
  const products = new Map(catalog.map((product) => [product.id, product]));

  const items: { productId: string; name: string; unit: string; quantity: number; priceMinor: number }[] = [];
  const inventory: InventoryRow[] = [];
  for (const item of input.items) {
    const product = products.get(item.productId);
    const query = db<InventoryRow>('location_products').where({ location_id: location.id, product_id: item.productId });
    if (lock) query.forUpdate();
    const row = await query.first();
    if (!row?.active || !product || row.on_hand - row.reserved < item.quantity) {
      throw new HttpError(409, 'STOCK_UNAVAILABLE', 'An item is unavailable in the requested quantity at this location.');
    }
    inventory.push(row);
    items.push({ ...item, name: product.name, unit: product.unit, priceMinor: row.price_minor });
  }

  const subtotalMinor = items.reduce((sum, item) => sum + item.priceMinor * item.quantity, 0);
  const quote = {
    locationId: location.id, areaId: area.id, items, subtotalMinor, feeMinor: area.fee_minor,
    totalMinor: subtotalMinor + area.fee_minor, currency: 'LKR',
  };
  return { location, area, inventory, quote: { ...quote, quoteVersion: fingerprint(quote) } };
}

export async function checkoutQuote(db: Knex, input: QuoteInput) {
  return (await priceCart(db, input, false)).quote;
}

export function placeOrder(db: Knex, customerId: string, key: string, input: CheckoutInput) {
  const requestHash = fingerprint(input);
  return retryDeadlock(() => db.transaction(async (tx) => {
    // Serialize checkout keys per customer before reading the order or locking inventory.
    await tx('users').where({ id: customerId }).forUpdate().first('id');
    const previous = await tx<OrderRow>('orders').where({ customer_id: customerId, checkout_key: key }).first();
    if (previous) {
      if (previous.request_hash !== requestHash) {
        throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'This checkout key already belongs to a different request.');
      }
      return { id: previous.id, created: false };
    }

    const { location, area, inventory, quote } = await priceCart(tx, input, true);
    if (quote.quoteVersion !== input.quoteVersion) {
      throw new HttpError(409, 'QUOTE_CHANGED', 'Price or delivery fee changed. Review the new total.');
    }

    const order: OrderRow = {
      id: randomUUID(), customer_id: customerId, location_id: location.id, delivery_area_id: area.id,
      delivery_area_name: area.name, pickup_address: location.pickup_address,
      delivery_address: input.deliveryAddress, contact_phone: input.contactPhone,
      subtotal_minor: quote.subtotalMinor, fee_minor: quote.feeMinor, total_minor: quote.totalMinor,
      status: 'placed', cash_status: 'due', checkout_key: key, request_hash: requestHash,
    };
    await tx('orders').insert(order);
    const lines: ItemRow[] = quote.items.map((item) => ({
      order_id: order.id, location_id: location.id, product_id: item.productId,
      name: item.name, unit: item.unit, quantity: item.quantity, price_minor: item.priceMinor,
    }));
    await tx('order_items').insert(lines);
    for (const [index, row] of inventory.entries()) {
      const line = lines[index];
      if (!line) throw new Error('Order inventory is inconsistent.');
      await tx('location_products').where({ location_id: row.location_id, product_id: row.product_id })
        .update({ reserved: row.reserved + line.quantity });
    }
    await tx('order_events').insert({ order_id: order.id, actor_id: customerId, action: 'placed', status: order.status });
    return { id: order.id, created: true };
  }));
}
