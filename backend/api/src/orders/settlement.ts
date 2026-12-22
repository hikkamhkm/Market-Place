import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { HttpError } from '../http.js';
import { notify } from '../admin/access.js';
import { recordAdminAudit } from '../admin/controls.js';
import { fingerprint, type OrderRow, type ItemRow } from './model.js';

export async function resolveReturn(db:Knex, actorId:string, id:string,
  input:{ resolution:'credit'|'replacement'; reason:string; restock:boolean }) {
  return db.transaction(async tx => {
    const order = await tx<OrderRow>('orders').where({id}).forUpdate().first();
    const settlement = await tx('delivery_settlements').where({order_id:id}).first();
    if (order?.status !== 'delivered' || settlement?.resolution !== 'pending') {
      throw new HttpError(409,'NOT_PENDING','There is no open partial return.');
    }
    const items = await tx('delivery_attempt_items as i').join('delivery_attempts as a','a.id','i.attempt_id')
      .where('a.order_id',id).where('a.outcome','delivered').where('i.returned_quantity','>',0)
      .orderBy('i.product_id');
    const replace = input.resolution === 'replacement';
    const replacementId = replace ? randomUUID() : null;
    const lines:ItemRow[] = [];
    for (const item of items) {
      const line = await tx<ItemRow>('order_items').where({order_id:id,product_id:item.product_id}).first();
      if (!line) throw new Error('Missing return item');
      const key = {location_id:order.location_id,product_id:item.product_id};
      const stock = await tx('location_products').where(key).forUpdate().first();
      const onHand = stock.on_hand + (input.restock ? item.returned_quantity : 0);
      const reserved = stock.reserved + (replace ? item.returned_quantity : 0);
      if (reserved > onHand || onHand > 1000000 || (replace && !stock.active)) {
        throw new HttpError(409,'STOCK_CONFLICT','Check available stock before replacing.');
      }
      await tx('location_products').where(key).update({on_hand:onHand,reserved});
      if (replacementId) lines.push({...line,order_id:replacementId,quantity:item.returned_quantity});
    }
    if (replacementId) {
      if (!await tx('locations').where({id:order.location_id,active:true}).first()) {
        throw new HttpError(409,'SHOP_UNAVAILABLE','Location is unavailable.');
      }
      const amount = settlement.credit_minor;
      await tx('orders').insert({...order,id:replacementId,status:'placed',cash_status:'due',subtotal_minor:amount,
        fee_minor:0,total_minor:amount,checkout_key:randomUUID(),request_hash:fingerprint(input),created_at:new Date(),updated_at:new Date()});
      await tx('order_items').insert(lines);
      await tx('order_events').insert({order_id:replacementId,actor_id:actorId,action:'replacement',status:'placed'});
    }
    await tx('delivery_settlements').where({order_id:id}).update({resolution:input.resolution,
      restocked:input.restock,replacement_id:replacementId});
    await tx('admin_issues').where({entity_type:'order',entity_id:id,title:'Partial return'})
      .whereIn('status',['open','in_progress']).update({status:'resolved',resolution:input.reason,assigned_to:actorId,updated_at:new Date()});
    await recordAdminAudit(tx,actorId,{action:'partial_return',entityType:'order',entityId:id,
      reason:input.reason,details:{...input,replacementId,amountMinor:settlement.credit_minor}});
    await notify(tx,order.customer_id,'Order #'+id.slice(0,8)+(replacementId
      ? ' - replacement #'+replacementId.slice(0,8)+' due on delivery, no extra delivery fee.'
      : ' - undelivered items deducted from cash due.'));
  });
}
