import type {Knex} from 'knex';
import {notify} from './access.js';
import {announceDeals} from '../catalog/offers.js';
import {sendStockAlerts} from '../vendors/community.js';

export async function checkDispatch(db:Knex,now=new Date()) {
  const active=['out_for_delivery','picked_up'];
  const orders=await db('orders as o').join('delivery_tracking as t','o.id','t.order_id')
    .whereIn('o.status',active).where(q=>q.where('t.deadline','<',now)
      .orWhereRaw('COALESCE(t.observed_at,t.started_at) < ?',[new Date(+now-60000)])
      .orWhere('t.gps_error',true)
      .orWhereIn('o.id',db('dispatch_messages').where({state:'pending'}).whereNull('escalated_at')
        .where('created_at','<',new Date(+now-120000)).select('order_id'))).pluck('o.id');
  if (!orders.length) return;
  const admins=await db('users as u').leftJoin('admin_permissions as p','p.user_id','u.id')
    .where({'u.role':'admin','u.active':true}).where(q=>q.whereNull('p.scope').orWhereIn('p.scope',['platform','delivery'])).pluck('u.id');
  for(const id of orders) await db.transaction(async tx=>{
    const order=await tx('orders').where({id}).whereIn('status',active).forUpdate().first();
    if(!order) return;
    const key={order_id:id};
    const trip=await tx('delivery_tracking').where(key).forUpdate().first();
    const prefix='Order #'+id.slice(0,8)+' · ';
    const messages=[];
    if(trip.deadline && trip.deadline<now && !trip.late_alert_at) {
      await tx('delivery_tracking').where(key).update({late_alert_at:now});
      messages.push('Delivery overdue');
      await notify(tx,order.customer_id,prefix+'Delivery is running late. Follow your order for updates.');
    }
    if((trip.gps_error || +(trip.observed_at??trip.started_at)<+now-60000) && !trip.offline_alert_at) {
      await tx('delivery_tracking').where(key).update({offline_alert_at:now});
      messages.push('GPS unavailable');
    }
    if(await tx('dispatch_messages').where({...key,state:'pending'}).whereNull('escalated_at')
      .where('created_at','<',new Date(+now-120000)).update({escalated_at:now})) messages.push('Delay needs a decision');
    if(messages.length) for(const user of admins) await notify(tx,user,prefix+messages.join(' · '));
  });
}

export function startAlerts(db:Knex) {
  const timers=[{run:checkDispatch,ms:15000},{run:announceDeals,ms:30000},{run:sendStockAlerts,ms:60000}].map(({run,ms})=>{
    let busy=false;
    const tick=async()=>{
      if(busy)return;
      busy=true;
      try {await run(db);}
      catch {console.error(JSON.stringify({event:'alert_scan_failed',job:run.name}));}
      finally {busy=false;}
    };
    void tick();
    return setInterval(()=>void tick(),ms);
  });
  return ()=>timers.forEach(clearInterval);
}
