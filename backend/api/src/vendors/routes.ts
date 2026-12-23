import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { HttpError } from '../http.js';
import { currentActor, requireRole, type Actor } from '../identity/identity.js';
import { changeFinance, financeInput, finances } from './finance.js';

const permissions = {
  role:z.enum(['employee','manager']), inventory:z.boolean(), pack:z.boolean()
};
const command = z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('invite'),email:z.email().max(254).toLowerCase(),...permissions}),
  z.strictObject({action:z.literal('update'),id:z.uuid(),...permissions}),
  z.strictObject({action:z.literal('remove'),id:z.uuid()}),
  z.strictObject({action:z.literal('revoke'),id:z.uuid()}),
  z.strictObject({action:z.literal('profile'),legalName:z.string().trim().min(1).max(160),
    registration:z.string().trim().min(1).max(100),phone:z.string().regex(/^\+?[0-9]{8,20}$/),
    district:z.string().trim().min(1).max(100)}),
]);
export const inviteDigest = (s:string)=>createHash('sha256').update(s).digest('hex');

async function authorize(db:Knex, actor:Actor, location_id:string, write=false) {
  requireRole(actor,'shop','admin');
  const query = db('locations').where({id:location_id,kind:'shop'});
  if (write) query.forUpdate();
  const location = await query.first();
  if (!location || (actor.role==='shop' && (!location.active || !await db('location_memberships')
    .where({location_id,user_id:actor.id,staff_role:'owner'}).first()))) {
    throw new HttpError(404,'SHOP_NOT_FOUND','Shop not found.');
  }
}

export async function acceptInvite(tx:Knex.Transaction, token:string, email:string, userId:string) {
  const key = {token_hash:inviteDigest(token),email,status:'pending'};
  const invitation = await tx('staff_invitations').where(key).where('expires_at','>',new Date()).forUpdate().first();
  if (!invitation || !await tx('locations').where({id:invitation.location_id,active:true}).first()) {
    throw new HttpError(409,'INVALID_INVITATION','The invitation is unavailable or expired.');
  }
  const {location_id,staff_role,can_inventory,can_pack} = invitation;
  if (await tx('location_memberships').where({location_id,user_id:userId}).first()) {
    throw new HttpError(409,'ALREADY_MEMBER','You are already a shop member.');
  }
  await tx('location_memberships').insert({location_id,user_id:userId,staff_role,can_inventory,can_pack});
  await tx('staff_invitations').where({id:invitation.id}).update({status:'accepted'});
  await tx('staff_events').insert({location_id,actor_id:userId,member_id:userId,action:'accepted',invitation_id:invitation.id});
}

async function changeTeam(tx:Knex.Transaction, location_id:string, actor_id:string, input:z.infer<typeof command>) {
  const event = {location_id,actor_id};
  if (input.action==='profile') {
    const fields = {legal_name:input.legalName,registration_ref:input.registration,phone:input.phone,district:input.district};
    await tx('vendor_profiles').insert({location_id,...fields}).onConflict('location_id').merge(fields);
    return {};
  }
  if (input.action==='revoke') {
    const updated = await tx('staff_invitations').where({location_id,id:input.id,status:'pending'}).update({status:'revoked'});
    if (!updated) throw new HttpError(409,'NOT_PENDING','Select a pending invitation.');
    await tx('staff_events').insert({...event,action:'revoked',invitation_id:input.id});
    return {};
  }
  const grants = input.action==='remove' ? {} : {staff_role:input.role,can_inventory:input.inventory,can_pack:input.pack};
  if (input.action==='invite') {
    const token = randomBytes(32).toString('base64url');
    const id = randomUUID();
    if (await tx('staff_invitations').where({location_id,email:input.email,status:'pending'}).where('expires_at','>',new Date()).first()) {
      throw new HttpError(409,'PENDING','Revoke the existing invitation first.');
    }
    await tx('staff_invitations').insert({...grants,id,location_id,email:input.email,invited_by:actor_id,
      token_hash:inviteDigest(token),expires_at:new Date(Date.now()+7*86400000)});
    await tx('staff_events').insert({...event,action:'invited',invitation_id:id,details:JSON.stringify(grants)});
    return {token};
  }
  const member = tx('location_memberships').where({location_id,user_id:input.id}).whereNot('staff_role','owner');
  if (!await member.clone().forUpdate().first()) throw new HttpError(404,'MEMBER_NOT_FOUND','Choose a staff member.');
  if (input.action==='remove') await member.delete();
  else await member.update(grants);
  await tx('staff_events').insert({...event,action:input.action==='remove'?'removed':'updated',
    member_id:input.id,details:JSON.stringify(grants)});
  return {};
}

export function vendorRoutes(db:Knex,signedIn:RequestHandler) {
  const router = Router();
  router.get('/vendors',signedIn,async (_req,res)=>{
    const actor = currentActor(res);
    requireRole(actor,'shop','admin');
    const shops = db('locations as l').where('l.kind','shop').select('l.id','l.name').orderBy('l.name');
    if (actor.role==='shop') shops.join('location_memberships as m','m.location_id','l.id')
      .where({'m.user_id':actor.id,'m.staff_role':'owner','l.active':true});
    res.json({shops:await shops});
  });
  router.get('/vendors/:id',signedIn,async (req,res)=>{
    const actor = currentActor(res);
    const location_id = z.uuid().parse(req.params.id);
    await authorize(db,actor,location_id);
    const members = await db('location_memberships as m').join('users as u','u.id','m.user_id')
      .where({location_id}).select('u.id','u.name','u.email','m.staff_role','m.can_inventory','m.can_pack');
    const invites = await db('staff_invitations').where({location_id}).select('id','email','status','expires_at');
    const events = await db('staff_events as e').join('users as u','u.id','e.actor_id').where({location_id})
      .select('e.*','u.name').orderBy('e.id','desc');
    const profile = await db('vendor_profiles').where({location_id}).first();
    res.json({members,invites,staffEvents:events,profile,...await finances(db,location_id,actor.role==='admin')});
  });
  router.post('/vendors/:id/team',signedIn,async (req,res)=>{
    const actor = currentActor(res);
    requireRole(actor,'shop');
    const id = z.uuid().parse(req.params.id);
    res.json(await db.transaction(async tx=>{
      await authorize(tx,actor,id,true);
      return changeTeam(tx,id,actor.id,command.parse(req.body));
    }));
  });
  router.post('/vendors/:id/finance',signedIn,async (req,res)=>{
    const actor = currentActor(res);
    const id = z.uuid().parse(req.params.id);
    await db.transaction(async tx=>{
      await authorize(tx,actor,id,true);
      await changeFinance(tx,actor,id,financeInput.parse(req.body));
    });
    res.sendStatus(204);
  });
  return router;
}
