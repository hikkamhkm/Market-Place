import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { HttpError } from '../http.js';
import { currentActor, requireRole } from '../identity/identity.js';
import { pagination, uuid, pageResult } from '../catalog/catalog.js';

export async function recordAdminAudit(db: Knex, actorId: string, input: { action: string; entityType: string; entityId: string; reason?: string; details?: unknown }) {
  await db('admin_audit_events').insert({ id: randomUUID(), actor_id: actorId, action: input.action, entity_type: input.entityType, entity_id: input.entityId, reason: input.reason ?? null, details: input.details ? JSON.stringify(input.details) : null });
}

export function adminControlRoutes(db: Knex, signedIn: RequestHandler) {
  const router = Router();
  router.get('/admin/audit-events', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const { page, limit } = pagination.parse(req.query);
    const rows = await db('admin_audit_events as event').join('users as actor', 'actor.id', 'event.actor_id')
      .select('event.id', 'event.action', 'event.entity_type as entityType', 'event.entity_id as entityId', 'event.reason', 'event.details', 'event.created_at as createdAt', 'actor.name as actorName')
      .orderBy('event.created_at', 'desc').limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows, page, limit));
  });
  router.get('/admin/issues', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const { page, limit } = pagination.parse(req.query);
    const rows = await db('admin_issues').orderBy('created_at', 'desc').limit(limit + 1).offset((page - 1) * limit);
    res.json(pageResult(rows, page, limit));
  });
  router.post('/admin/issues', signedIn, async (req, res) => {
    const actor = currentActor(res); requireRole(actor, 'admin');
    const input = z.strictObject({ entityType: z.string().trim().min(1).max(40), entityId: uuid, title: z.string().trim().min(1).max(160), description: z.string().trim().min(1).max(1000) }).parse(req.body);
    const issue = { id: randomUUID(), reporter_id: actor.id, entity_type: input.entityType, entity_id: input.entityId, title: input.title, description: input.description, status: 'open' as const };
    await db('admin_issues').insert(issue); await recordAdminAudit(db, actor.id, { action: 'issue_created', entityType: input.entityType, entityId: input.entityId, details: { title: input.title } });
    res.status(201).json({ issue });
  });
  router.patch('/admin/issues/:id', signedIn, async (req, res) => {
    const actor = currentActor(res); requireRole(actor, 'admin');
    const input = z.strictObject({ status: z.enum(['open', 'in_progress', 'resolved', 'closed']), resolution: z.string().trim().max(1000).optional() }).parse(req.body);
    const id = uuid.parse(req.params.id); const changed = await db('admin_issues').where({ id }).update({ status: input.status, resolution: input.resolution ?? null, assigned_to: actor.id, updated_at: new Date() });
    if (!changed) throw new HttpError(404, 'ISSUE_NOT_FOUND', 'Issue not found.');
    const issue = await db('admin_issues').where({ id }).first(); await recordAdminAudit(db, actor.id, { action: 'issue_updated', entityType: issue.entity_type, entityId: issue.entity_id, details: { issueId: id, status: input.status } });
    res.status(204).end();
  });
  return router;
}
