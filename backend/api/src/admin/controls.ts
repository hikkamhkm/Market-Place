import { auditContext, scopes } from './access.js';
import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { HttpError } from '../http.js';
import { currentActor, requireRole } from '../identity/identity.js';
import { pagination, uuid, pageResult } from '../catalog/catalog.js';

export async function recordAdminAudit(db: Knex, actorId: string, input: { action: string; entityType: string; entityId: string; reason?: string; details?: unknown }) {
  const context = auditContext.getStore();
  await db('admin_audit_events').insert({ id: randomUUID(), actor_id: actorId, action: input.action,
    actor_scope: context?.scope, request_id: context?.requestId, entity_type: input.entityType,
    entity_id: input.entityId, reason: input.reason ?? null, details: input.details ? JSON.stringify(input.details) : null });
}

export function adminControlRoutes(db: Knex, signedIn: RequestHandler) {
  const router = Router();
  router.get('/admin/approval-center',signedIn,async(_req,res)=>{
    requireRole(currentActor(res),'admin');
    const queues = [
      ['shops','shop_applications','status','pending'],
      ['photos','product_reviews','status','pending'],
      ['offers','offers','status','pending'],
      ['branding','storefront_versions','status','pending'],
      ['community','order_complaints','status','open'],
      ['tracking','dispatch_messages','state','pending'],
      ['accounts','vendor_payouts','status','pending'],
    ] as const;
    const counts=await Promise.all(queues.map(async ([name,table,column,status])=>{
      const row=await db(table).where(column,status).count('* as n').first();
      return [name,Number(row?.n??0)];
    }));
    res.json(Object.fromEntries(counts));
  });
  router.get('/notifications', signedIn, async (_req,res) => {
    const items = await db('notifications').where({ user_id: currentActor(res).id })
      .select('id','message','created_at as at').orderBy('id','desc').limit(30);
    res.json({ items });
  });
  router.get('/admin/permissions', signedIn, async (_req,res) => {
    requireRole(currentActor(res),'admin');
    const items = await db('users as u').leftJoin('admin_permissions as p','p.user_id','u.id')
      .where('u.role','admin').select('u.id','u.name','u.email','p.scope');
    res.json({ items });
  });
  router.patch('/admin/permissions/:id', signedIn, async (req,res) => {
    const actor = currentActor(res);
    requireRole(actor,'admin');
    const id = uuid.parse(req.params.id);
    const { scope, reason } = z.strictObject({ scope:z.enum(scopes), reason:z.string().trim().min(1).max(500) }).parse(req.body);
    if (actor.id === id) throw new HttpError(409,'SELF_CHANGE','Another platform admin must change your role.');
    await db.transaction(async tx => {
      const users = await tx('users').whereIn('id',[actor.id,id]).where({ role:'admin',active:true }).orderBy('id').forUpdate();
      const own = await tx('admin_permissions').where({user_id:actor.id}).first();
      if (users.length !== 2 || (own && own.scope !== 'platform')) throw new HttpError(403,'FORBIDDEN','Check admin permissions.');
      await tx('admin_permissions').insert({user_id:id,scope}).onConflict('user_id').merge();
      await recordAdminAudit(tx,actor.id,{action:'role_changed',entityType:'admin',entityId:id,reason,details:{scope}});
    });
    res.sendStatus(204);
  });
  router.get('/admin/performance', signedIn, async (_req,res) => {
    const actor = currentActor(res);
    requireRole(actor,'admin','shop');
    const query = db('locations as l').where('l.kind','shop').select('l.name','l.id');
    if (actor.role === 'shop') query.join('location_memberships as m','m.location_id','l.id')
      .where('m.user_id',actor.id).where('m.staff_role','owner');
    const totals = db('orders as o').leftJoin('order_events as e',function(){
      this.on('e.order_id','o.id').andOnVal('e.action','=','cancel');
    }).leftJoin('users as u','u.id','e.actor_id').where('o.created_at','>=',new Date(Date.now()-30*86400000))
      .select('o.location_id',db.raw("COUNT(*) AS total, SUM(IF(u.role='shop',1,0)) AS cancelled, SUM(o.status='delivered') AS delivered, SUM(o.status='returned') AS returned"))
      .groupBy('o.location_id');
    const items = await query.leftJoin(totals.as('stats'),'stats.location_id','l.id').select('stats.*').orderBy('l.name');
    res.json({items});
  });
  router.get('/admin/audit-events', signedIn, async (req, res) => {
    requireRole(currentActor(res), 'admin');
    const { page, limit } = pagination.parse(req.query);
    const filters = z.object({ actor_id:uuid.optional(), action:z.string().max(80).optional(), entity_id:uuid.optional(),
      actor_scope:z.enum(scopes).optional(), entity_type:z.string().max(40).optional(), result:z.enum(['success','denied']).optional(),
      request_id:uuid.optional(), from:z.iso.date().optional(), to:z.iso.date().optional(), download:z.literal('json').optional() }).parse(req.query);
    const {from,to,download,...exact} = filters;
    const query = db('admin_audit_events as event').join('users as actor', 'actor.id', 'event.actor_id')
      .select('event.actor_id','event.actor_scope','event.request_id','event.result')
      .select('event.id', 'event.action', 'event.entity_type as entityType', 'event.entity_id as entityId', 'event.reason', 'event.details', 'event.created_at as createdAt', 'actor.name as actorName')
      .orderBy('event.created_at', 'desc').orderBy('event.id','desc');
    for (const [field,value] of Object.entries(exact)) query.where('event.'+field,value);
    if (from) query.where('event.created_at','>=',new Date(from));
    if (to) query.where('event.created_at','<',new Date(Date.parse(to)+86400000));
    if (download) {
      const actor = currentActor(res);
      const items = await query.limit(1001);
      await recordAdminAudit(db,actor.id,{action:'audit_export',entityType:'admin',entityId:actor.id,details:filters});
      res.json({generatedAt:new Date(),exportedBy:actor.id,filters,truncated:items.length>1000,items:items.slice(0,1000)});
      return;
    }
    const rows = await query.limit(limit + 1).offset((page - 1) * limit);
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
