import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { HttpError } from '../http.js';

export const scopes = ['platform','vendor','catalog','delivery','audit'] as const;
export const auditContext = new AsyncLocalStorage<{ requestId: string; scope: string }>();

export async function scopeOf(db: Knex, id: string): Promise<string> {
  return (await db('admin_permissions').where({ user_id: id }).first())?.scope ?? 'platform';
}

const routes: Record<string, string[]> = {
  vendor: ['/admin/shop-applications','/admin/shops','/admin/performance','/branding','/admin/community'],
  catalog: ['/admin/categories','/staff/locations','/catalog-review','/admin/offers'],
  delivery: ['/orders','/admin/riders','/admin/delivery-areas','/admin/dispatch'],
  audit: ['/admin/audit-events'],
};

export async function authorizeAdmin(db: Knex, id: string, scope: string, route: string, method: string, requestId: string) {
  if (scope === 'platform' || ['/me','/logout','/notifications'].includes(route)) return;
  if (scope === 'vendor' && route === '/staff/locations' && method === 'GET') return;
  if (routes[scope]?.some(prefix => route === prefix || route.startsWith(prefix + '/'))) return;
  await db.transaction(async tx => {
    await tx('admin_audit_events').insert({ id: randomUUID(), actor_id: id, actor_scope: scope,
      action: 'permission_denied', result: 'denied', entity_type: 'admin', entity_id: id,
      request_id: requestId, reason: method + ' ' + route });
    const count = await tx('admin_audit_events').where({ actor_id: id, result: 'denied' })
      .where('created_at','>=',new Date(Date.now()-600000)).count('* as n').first();
    if (Number(count?.n) >= 3) await openIssue(tx, id, 'admin', id, 'Repeated denied access', 'Review the last ten minutes of admin activity.');
  });
  throw new HttpError(403,'FORBIDDEN','Your admin role does not permit this action.');
}

export async function openIssue(db: Knex, reporter: string, entity: string, id: string, title: string, description: string) {
  const key = { entity_type: entity, entity_id: id, title };
  if (!await db('admin_issues').where(key).whereIn('status',['open','in_progress']).first()) {
    await db('admin_issues').insert({ ...key, id: randomUUID(), reporter_id: reporter, description });
  }
}

export async function notify(db: Knex, userId: string, message: string) {
  await db('notifications').insert({ user_id: userId, message });
}
