import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { fixtureActor, integration } from './support.mjs';

test('admin issue lifecycle is restricted, auditable, and fully stateful', async (t) => {
  const context = await integration(t);
  const { db, request, cleanup } = context;
  const admin = await fixtureActor(context, 'admin');
  const shop = await fixtureActor(context, 'shop');
  const entityId = randomUUID();
  const created = await request('/admin/issues', { method: 'POST', token: admin.token, body: {
    entityType: 'product', entityId, title: 'Incorrect stock', description: 'Stock needs review.',
  } });
  assert.equal(created.status, 201);
  const issueId = created.data.issue.id;
  cleanup(async () => {
    await db('admin_audit_events').whereIn('entity_id', [entityId]).delete();
    await db('admin_issues').where({ id: issueId }).delete();
  });
  assert.equal((await request('/admin/issues', { token: shop.token })).status, 403);
  assert.equal((await request(`/admin/issues/${issueId}`, { method: 'PATCH', token: shop.token, body: { status: 'in_progress' } })).status, 403);
  for (const status of ['in_progress', 'resolved', 'closed']) {
    const result = await request(`/admin/issues/${issueId}`, { method: 'PATCH', token: admin.token, body: { status, resolution: status === 'resolved' ? 'Stock checked.' : undefined } });
    assert.equal(result.status, 204);
  }
  const issue = await db('admin_issues').where({ id: issueId }).first();
  assert.equal(issue.status, 'closed');
  assert.equal((await db('admin_audit_events').where({ entity_type: 'product', entity_id: entityId }).whereIn('action', ['issue_created', 'issue_updated'])).length, 4);
});

test('admin audit trail is not readable by vendors', async (t) => {
  const context = await integration(t);
  const { request } = context;
  const shop = await fixtureActor(context, 'shop');
  assert.equal((await request('/admin/audit-events', { token: shop.token })).status, 403);
});
