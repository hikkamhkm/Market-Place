import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { Actor } from '../identity/identity.js';
import type { OrderRow } from '../orders/model.js';
import { z } from 'zod';
import { HttpError } from '../http.js';
import { recordAdminAudit } from '../admin/controls.js';
import { notify } from '../admin/access.js';

const reason = z.string().trim().min(1).max(500);
const amount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const financeInput = z.discriminatedUnion('action',[
  z.strictObject({ action:z.literal('account'), holder:z.string().trim().min(1).max(160),
    providerRef:z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{3,99}$/), lastFour:z.string().regex(/^\d{4}$/) }),
  z.strictObject({ action:z.literal('verify'), accountId:z.uuid(), reason }),
  z.strictObject({ action:z.literal('rule'), kind:z.enum(['percent','fixed']), rate:amount.max(4294967295), reason }),
  z.strictObject({ action:z.literal('adjust'), orderId:z.uuid(), feeMinor:amount, reason }),
  z.strictObject({ action:z.literal('request'), accountId:z.uuid(), start:z.iso.date(), cadence:z.enum(['weekly','monthly']), reason }),
  z.strictObject({ action:z.literal('decide'), payoutId:z.uuid(), status:z.enum(['approved','rejected','paid','failed']),
    reference:z.string().trim().min(1).max(120).optional(), reason }),
]);

function conflict(message:string): never {
  throw new HttpError(409,'SETTLEMENT_CONFLICT',message);
}

export async function earn(tx:Knex.Transaction, order:OrderRow, credit:number) {
  const location_id = order.location_id;
  if (!await tx('locations').where({id:location_id,kind:'shop'}).first()) return;
  const rule = await tx('commission_rules').where({location_id}).orderBy('id','desc').first();
  const gross = Number(order.subtotal_minor) - credit;
  const fee = !rule ? null : rule.kind === 'fixed' ? Math.min(gross,rule.rate)
    : Number((BigInt(gross)*BigInt(rule.rate)+5000n)/10000n);
  await tx('vendor_earnings').insert({order_id:order.id,location_id,rule_id:rule?.id ?? null,
    gross_minor:gross,fee_minor:fee,earned_at:new Date()});
}

export async function finances(db:Knex, location_id:string, admin:boolean) {
  const scoped = {location_id};
  const earnings = await db('vendor_earnings as e').leftJoin('vendor_payouts as p','p.id','e.payout_id')
    .leftJoin('delivery_settlements as s','s.order_id','e.order_id')
    .where('e.location_id',location_id).select('e.*','p.status','s.resolution').orderBy('e.earned_at','desc');
  const outstanding = earnings.reduce((sum,e)=>sum+(e.fee_minor == null || e.status==='paid' ? 0
    : Number(e.gross_minor)-Number(e.fee_minor)),0);
  const accounts = await db('payout_accounts').where(scoped)
    .select('id','holder','last_four','verified_at',...(admin?['provider_ref']:[]));
  const rules = await db('commission_rules').where(scoped).orderBy('id','desc');
  const adjustments = await db('commission_adjustments').whereIn('order_id',
    db('vendor_earnings').where(scoped).select('order_id')).orderBy('id','desc');
  const payouts = await db('vendor_payouts').where(scoped).orderBy('created_at','desc');
  const events = await db('payout_events').whereIn('payout_id',db('vendor_payouts').where(scoped).select('id')).orderBy('id','desc');
  const items = await db('payout_items').whereIn('payout_id',db('vendor_payouts').where(scoped).select('id'));
  return {earnings,outstanding,accounts,rules,adjustments,payouts,events,items};
}

export async function changeFinance(tx:Knex.Transaction, actor:Actor, location_id:string, input:z.infer<typeof financeInput>) {
  const ownerAction = input.action==='account' || input.action==='request';
  if (ownerAction !== (actor.role==='shop')) throw new HttpError(403,'FORBIDDEN','Wrong role for this operation.');
  const actor_id = actor.id;
  const scoped = {location_id};
  if (input.action==='account') {
    await tx('payout_accounts').insert({id:randomUUID(),location_id,holder:input.holder,
      provider_ref:input.providerRef,last_four:input.lastFour,created_by:actor.id});
    return;
  }
  const audit = async (entityId:string, action:string, explanation:string) => {
    await recordAdminAudit(tx,actor_id,{entityType:'vendor',entityId:location_id,action,reason:explanation,details:{target:entityId}});
  };
  if (input.action==='verify') {
    const changed = await tx('payout_accounts').where({...scoped,id:input.accountId}).whereNull('verified_at')
      .update({verified_at:new Date(),verified_by:actor_id});
    if (!changed) conflict('Select an unverified account for this shop.');
    await audit(input.accountId,'account_verified',input.reason);
    return;
  }
  if (input.action==='rule') {
    if (input.kind==='percent' && input.rate>10000) conflict('The rate cannot exceed 100%.');
    const [id] = await tx('commission_rules').insert({...scoped,kind:input.kind,rate:input.rate,created_by:actor_id,reason:input.reason});
    await audit(String(id),'commission_rule_created',input.reason);
    return;
  }
  if (input.action==='adjust') {
    const key = {...scoped,order_id:input.orderId};
    const row = await tx('vendor_earnings').where(key).forUpdate().first();
    if (!row || row.payout_id || input.feeMinor>Number(row.gross_minor)) conflict('Check the order, fee and payout status.');
    await tx('commission_adjustments').insert({order_id:row.order_id,previous_minor:row.fee_minor,
      revised_minor:input.feeMinor,actor_id,reason:input.reason});
    await tx('vendor_earnings').where(key).update({fee_minor:input.feeMinor});
    await audit(row.order_id,'commission_adjusted',input.reason);
    return;
  }
  if (input.action==='request') {
    const account = await tx('payout_accounts').where({...scoped,id:input.accountId}).whereNotNull('verified_at').first();
    if (!account) conflict('Choose a verified payout account.');
    const end = new Date(input.start);
    if (input.cadence==='weekly') end.setUTCDate(end.getUTCDate()+7);
    else {
      if (end.getUTCDate()!==1) conflict('Monthly periods must begin on the first day.');
      end.setUTCMonth(end.getUTCMonth()+1);
    }
    const rows = await tx('vendor_earnings as e').leftJoin('delivery_settlements as s','s.order_id','e.order_id')
      .where('e.location_id',location_id).whereNull('e.payout_id').whereNotNull('e.fee_minor')
      .whereRaw("COALESCE(s.resolution,'full') <> 'pending'").where('e.earned_at','>=',new Date(input.start))
      .where('e.earned_at','<',end).select('e.*').forUpdate();
    const id = randomUUID();
    const items = rows.map(e=>({order_id:e.order_id,payout_id:id,amount_minor:Number(e.gross_minor)-Number(e.fee_minor)}));
    const total = items.reduce((sum,i)=>sum+i.amount_minor,0);
    if (!Number.isSafeInteger(total) || total<=0) conflict('No payable balance for this period.');
    await tx('vendor_payouts').insert({id,location_id,account_id:account.id,cadence:input.cadence,
      period_start:input.start,period_end:end.toISOString().slice(0,10),amount_minor:total,status:'pending'});
    await tx('payout_items').insert(items);
    await tx('vendor_earnings').where(scoped).whereIn('order_id',items.map(i=>i.order_id)).update({payout_id:id});
    await tx('payout_events').insert({payout_id:id,actor_id,status:'pending',reason:input.reason});
    return;
  }
  const {payoutId:id,status,reference} = input;
  const payout = await tx('vendor_payouts').where({...scoped,id}).forUpdate().first();
  if (!payout || payout.status!==(['approved','rejected'].includes(status)?'pending':'approved')) {
    conflict('Invalid payout transition. Refresh the current status.');
  }
  if (status==='paid' && !reference) conflict('An external payment reference is required.');
  try {
    await tx('vendor_payouts').where({id}).update({status,payment_ref:status==='paid'?reference:null});
  } catch(error) {
    if ((error as {code?:string}).code==='ER_DUP_ENTRY') conflict('This payment reference has already been recorded.');
    throw error;
  }
  if (status==='rejected' || status==='failed') await tx('vendor_earnings').where({payout_id:id}).update({payout_id:null});
  await tx('payout_events').insert({payout_id:id,actor_id,status,reason:input.reason});
  await audit(id,'payout_'+status,input.reason);
  const owners = await tx('location_memberships').where({...scoped,staff_role:'owner'});
  for (const owner of owners) await notify(tx,owner.user_id,'Payout '+id+' is '+status+'.');
}
