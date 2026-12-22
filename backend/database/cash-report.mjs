import { fileURLToPath } from 'node:url';
import { connectDatabase } from '../api/dist/database.js';
import { readConfig } from '../api/dist/config.js';

export function cashReport(db, start, end) {
  return db('order_events as event')
    .join('orders as orders', 'event.order_id', 'orders.id')
    .leftJoin('delivery_settlements as settlement', 'settlement.order_id', 'orders.id')
    .join('locations as location', 'orders.location_id', 'location.id')
    .join('users as rider', 'event.actor_id', 'rider.id')
    .where({ 'event.action': 'deliver', 'orders.cash_status': 'collected', 'orders.status': 'delivered' })
    .where('event.created_at', '>=', start)
    .where('event.created_at', '<', end)
    .orderBy(['rider.id', 'location.id', 'event.created_at', 'event.sequence'])
    .select({
      orderId: 'orders.id',
      collectedAt: 'event.created_at',
      riderId: 'rider.id',
      riderName: 'rider.name',
      locationId: 'location.id',
      locationName: 'location.name',
      locationKind: 'location.kind',
      subtotalMinor: db.raw('orders.subtotal_minor - COALESCE(settlement.credit_minor,0)'),
      deliveryFeeMinor: 'orders.fee_minor',
      collectedMinor: db.raw('COALESCE(settlement.collected_minor,orders.total_minor)'),
    });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const inputs = process.argv.slice(2);
  const [start, end] = inputs.map((input) => new Date(input));
  const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
  if (inputs.length !== 2 || !inputs.every((input) => timestamp.test(input)) || !(start < end)) {
    console.error('Provide an inclusive start and exclusive end as ISO timestamps with time zones.');
    process.exitCode = 1;
  } else {
    const db = connectDatabase(readConfig().databaseUrl);
    try {
      const rows = await cashReport(db, start, end);
      console.log(JSON.stringify({ start, end, currency: 'LKR', collections: rows }, null, 2));
    } catch {
      console.error('Cash reconciliation report failed.');
      process.exitCode = 1;
    } finally {
      await db.destroy();
    }
  }
}
