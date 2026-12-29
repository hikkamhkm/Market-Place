import { randomInt } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { notify } from '../admin/access.js';
import { recordAdminAudit } from '../admin/controls.js';
import { uuid } from '../catalog/catalog.js';
import { HttpError } from '../http.js';
import { currentActor, requireRole, type Actor } from '../identity/identity.js';
import type { OrderRow } from './model.js';

const active = ['picked_up','out_for_delivery'];
const beforePickup = ['placed','packing','ready'];
const minute = 60_000;
const target = 15 * minute;
const code = () => String(randomInt(100000,1000000));
const clearGps = { latitude:null, longitude:null, observed_at:null, nearby_at:null, gps_error:false };
const conflict = (message:string) => new HttpError(409,'TRACKING_CONFLICT',message);

interface Trip {
  order_id:string;
  pickup_code:string|null;
  delivery_code:string|null;
  attempts:number;
  last_attempt:Date|null;
  started_at:Date|null;
  deadline:Date|null;
  observed_at:Date|null;
  nearby_at:Date|null;
  latitude:number|null;
  longitude:number|null;
  gps_error:boolean;
}
type Point = {latitude:number;longitude:number};

export async function notifyShop(tx:Knex, order:Pick<OrderRow,'location_id'|'id'>, text:string) {
  const staff = await tx('location_memberships').where({location_id:order.location_id,can_pack:true}).pluck('user_id');
  for (const id of staff) await notify(tx,id,'Order #'+order.id.slice(0,8)+' · '+text);
}

// All writes serialize on the order row. Bad guesses must commit the attempt counter only.
export async function transitionTracking(tx:Knex, order:OrderRow, actor:Actor, action:string, otp?:string) {
  if (!['pickup','deliver','retry-delivery','fail-delivery','confirm-return','cancel'].includes(action)) return;
  const key = {order_id:order.id};
  const trip = await tx<Trip>('delivery_tracking').where(key).first();
  const expected = action==='pickup' ? trip?.pickup_code : action==='deliver' ? trip?.delivery_code : null;
  const now = new Date();
  if (expected && trip) {
    const recent = trip.last_attempt && now.getTime()-trip.last_attempt.getTime()<5*minute;
    if (recent && trip.attempts>=5) throw new HttpError(429,'OTP_LOCKED','Try again five minutes after the last attempt.');
    if (!otp) throw new HttpError(422,'OTP_REQUIRED','Enter the six-digit handover code.');
    if (otp!==expected) {
      await tx('delivery_tracking').where(key).update({attempts:recent ? trip.attempts+1 : 1,last_attempt:now});
      return new HttpError(422,'OTP_INVALID','Incorrect handover code.');
    }
  }
  if (action==='pickup'||action==='retry-delivery') {
    const fields = { ...clearGps, started_at:now, deadline:new Date(now.getTime()+target),
      pickup_code:null, attempts:0, last_attempt:null, late_alert_at:null, offline_alert_at:null };
    await tx('delivery_tracking').insert({...key,...fields}).onConflict('order_id').merge(fields);
    if (action==='pickup') await notifyShop(tx,order,actor.name+' collected the order. Delivery target is 15 minutes.');
  } else if (trip) {
    await tx('delivery_tracking').where(key).update({...clearGps,pickup_code:null,
      delivery_code:action==='fail-delivery' && trip.delivery_code ? code() : null});
    await tx('dispatch_messages').where({...key,state:'pending'}).update({state:'closed',decided_at:now});
  }
}

function distance(a:Point,b:Point) {
  const rad = Math.PI/180;
  const h = Math.sin((b.latitude-a.latitude)*rad/2)**2 +
    Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin((b.longitude-a.longitude)*rad/2)**2;
  return Math.round(12742000*Math.asin(Math.min(1,Math.sqrt(h))));
}

async function destination(db:Knex,id:string):Promise<Point|null> {
  const row = await db('order_destinations').where({order_id:id}).first('latitude','longitude');
  if (row?.latitude==null || row.longitude==null) return null;
  return {latitude:Number(row.latitude),longitude:Number(row.longitude)};
}

function snapshot(trip:Trip|undefined, pin:Point|null, now:number) {
  if (!trip?.started_at || !trip.deadline) return null;
  const start = trip.started_at.getTime();
  const deadline = trip.deadline.getTime();
  const last = trip.observed_at?.getTime();
  const stale = Boolean(trip.gps_error) || now-(last??start)>minute;
  const position = !stale && trip.latitude!=null && trip.longitude!=null
    ? {latitude:trip.latitude,longitude:trip.longitude} : null;
  const meters = pin && position ? distance(position,pin) : null;
  // Keyless estimate using straight-line distance and an effective speed of 15 km/h.
  const eta = meters==null ? null : now + Math.max(minute,meters*240) + Math.max(0,deadline-start-target);
  return { start, originalDeadline:start+target, deadline, last, stale, position, meters, eta,
    nearby:meters!=null && meters<=200, late:now>deadline, atRisk:eta!=null && eta>deadline };
}

function visible(db:Knex, actor:Actor) {
  const query = db('orders as o').join('locations as l','l.id','o.location_id')
    .leftJoin('delivery_assignments as a','a.order_id','o.id').leftJoin('users as r','r.id','a.rider_id');
  if (actor.role==='customer') query.where('o.customer_id',actor.id);
  else if (actor.role==='rider') query.where('a.rider_id',actor.id);
  else if (actor.role==='shop') query.join('location_memberships as m','m.location_id','l.id')
    .where({'m.user_id':actor.id,'m.can_pack':true,'l.active':true,'l.kind':'shop'});
  else requireRole(actor,'admin');
  return query;
}

function pickupCode(actor:Actor, kind:string, status:string, value:string|null) {
  if (status==='ready' && (actor.role==='shop' || (actor.role==='admin' && kind==='warehouse'))) return value;
}

const text = z.string().trim().min(1).max(500);
const updateSchema = z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('enable')}),
  z.strictObject({type:z.literal('gps'),latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180),
    timestamp:z.number().int().positive()}),
  z.strictObject({type:z.literal('offline')}),
  z.strictObject({type:z.literal('chat'),message:text}),
  z.strictObject({type:z.literal('delay'),reason:z.enum(['Traffic','Heavy rain','Bike breakdown','Blocked road',
    'Wrong address','No response','Damaged goods','Emergency','Other']),minutes:z.union([z.literal(0),z.literal(5),z.literal(10),z.literal(15)]),
    message:z.string().trim().max(500).default('')}),
  z.strictObject({type:z.literal('decision'),id:z.string().regex(/^\d{1,20}$/),approve:z.boolean(),message:text,
    minutes:z.number().int().min(1).max(30).optional()}),
]);

async function update(db:Knex,actor:Actor,id:string,input:z.infer<typeof updateSchema>) {
  await db.transaction(async tx=>{
    const key = {order_id:id};
    const order = await tx<OrderRow>('orders').where({id}).forUpdate().first();
    const missing = new HttpError(404,'ORDER_NOT_FOUND','Order not found.');
    if (!order) throw missing;
    const trip = await tx<Trip>('delivery_tracking').where(key).first();
    if (input.type==='enable') {
      requireRole(actor,'customer');
      if (order.customer_id!==actor.id) throw missing;
      if (!beforePickup.includes(order.status)) throw conflict('Enable codes before pickup.');
      if (!trip) await tx('delivery_tracking').insert({...key,pickup_code:code(),delivery_code:code()});
      return;
    }
    if (input.type==='decision') requireRole(actor,'admin');
    else if (input.type==='chat') requireRole(actor,'rider','admin');
    else requireRole(actor,'rider');
    const rider = (await tx('delivery_assignments').where(key).first())?.rider_id;
    if (!rider || (actor.role==='rider' && rider!==actor.id)) throw missing;
    if (!active.includes(order.status) || !trip?.deadline) throw conflict('Delivery tracking is inactive.');
    const now = Date.now();
    const label = 'Order #'+id.slice(0,8)+' · ';
    if (input.type==='gps') {
      if (input.timestamp < now-minute || input.timestamp>now+10000) throw new HttpError(409,'GPS_TIME','GPS fix is out of date. Check device time.');
      if (trip.observed_at && input.timestamp<=trip.observed_at.getTime()) return;
      const pin = await destination(tx,id);
      const nearby = pin && !trip.nearby_at && distance(input,pin)<=200;
      if (nearby) await notify(tx,order.customer_id,label+'Your rider is nearby. Please be ready.');
      await tx('delivery_tracking').where(key).update({latitude:input.latitude,longitude:input.longitude,
        observed_at:new Date(input.timestamp),gps_error:false,offline_alert_at:null,...(nearby && {nearby_at:new Date(now)})});
      return;
    }
    if (input.type==='offline') {
      await tx('delivery_tracking').where(key).update({gps_error:true,latitude:null,longitude:null});
      return;
    }
    const thread = {...key,rider_id:rider};
    if (input.type==='decision') {
      const pending = await tx('dispatch_messages').where({...thread,id:input.id,state:'pending'}).first();
      if (!pending) throw conflict('This request is no longer pending.');
      const minutes = input.approve ? input.minutes ?? pending.minutes : 0;
      if (input.approve && !minutes) throw conflict('Choose an extension in minutes.');
      const state = input.approve ? 'approved' : 'rejected';
      await tx('dispatch_messages').where({id:input.id}).update({state,decided_by:actor.id,decided_at:new Date(now),minutes});
      if (minutes) {
        const deadline = new Date(trip.deadline.getTime()+minutes*minute);
        await tx('delivery_tracking').where(key).update({deadline,late_alert_at:null});
        await notify(tx,order.customer_id,label+'Delivery target extended by '+minutes+' minutes.');
        await notifyShop(tx,order,'Delivery delayed by '+minutes+' minutes.');
      }
      await notify(tx,rider,label+'Delay request '+state+'. '+input.message);
    }
    if (input.type==='delay') {
      if (await tx('dispatch_messages').where({...thread,state:'pending'}).first()) throw conflict('A delay is pending. Send a chat update instead.');
      await notify(tx,order.customer_id,label+'The rider reported a delay. Dispatch is reviewing it.');
    }
    await tx('dispatch_messages').insert({...thread,actor_id:actor.id,message:input.message,
      ...(input.type==='delay' && {reason:input.reason,minutes:input.minutes,state:'pending'})});
    if (actor.role==='admin') {
      await recordAdminAudit(tx,actor.id,{action:'dispatch_'+input.type,entityType:'order',entityId:id,
        details:input.type==='decision'?input:undefined});
      if (input.type==='chat') await notify(tx,rider,label+'Dispatch sent a message.');
    } else {
      const admins = await tx('users as u').leftJoin('admin_permissions as p','p.user_id','u.id')
        .where({'u.role':'admin','u.active':true}).where(q=>q.whereNull('p.scope').orWhereIn('p.scope',['delivery','platform'])).pluck('u.id');
      for (const user of admins) await notify(tx,user,label+(input.type==='delay'?'Delay reported · '+input.reason:'Rider sent a message.'));
    }
  });
}

export function trackingRoutes(db:Knex,signedIn:RequestHandler) {
  const router = Router();
  router.get('/orders/dispatch/active',signedIn,async (req,res)=>{
    const actor = currentActor(res);
    requireRole(actor,'admin','shop');
    const page = z.coerce.number().int().min(1).max(10000).default(1).parse(req.query.page);
    const rows = await visible(db,actor).leftJoin('delivery_tracking as t','t.order_id','o.id')
      .leftJoin('order_destinations as dest','dest.order_id','o.id')
      .leftJoin('dispatch_messages as d',function(){this.on('d.order_id','o.id').andOnVal('d.state','=','pending');})
      .whereIn('o.status',['ready',...active]).select('o.id','o.status','l.kind','l.name','r.name as rider','t.*',
        'd.reason','d.created_at as requestedAt','dest.latitude as destLat','dest.longitude as destLon')
      .orderByRaw('d.id IS NULL, t.deadline IS NULL, t.deadline, o.id').limit(51).offset((page-1)*50);
    const now = Date.now();
    res.set('Cache-Control','no-store').json({more:rows.length>50,items:rows.slice(0,50).map(row=>({
      id:row.id,status:row.status,name:row.name,rider:row.rider,
      pickupCode:pickupCode(actor,row.kind,row.status,row.pickup_code),
      ...(actor.role==='admin' && {reason:row.reason,escalated:row.requestedAt && now-row.requestedAt.getTime()>2*minute,
        tracking:snapshot(row,row.destLat==null?null:{latitude:Number(row.destLat),longitude:Number(row.destLon)},now)}),
    }))});
  });

  router.get('/orders/:id/tracking',signedIn,async (req,res)=>{
    const id = uuid.parse(req.params.id);
    const actor = currentActor(res);
    const row = await visible(db,actor).leftJoin('delivery_tracking as t','t.order_id','o.id')
      .where('o.id',id).first('o.status','l.kind','a.rider_id','r.name as rider','t.*');
    if (!row) throw new HttpError(404,'ORDER_NOT_FOUND','Order not found.');
    const moving = active.includes(row.status);
    const pin = moving && actor.role!=='shop' ? await destination(db,id) : null;
    const support = actor.role==='admin' || actor.role==='rider';
    const messages = support && (moving || actor.role==='admin') ? await db('dispatch_messages')
      .where({order_id:id,...(actor.role==='rider' && {rider_id:actor.id})})
      .select('id','message','created_at as at','state','minutes','reason',db.raw('actor_id = rider_id as fromRider'))
      .orderBy('id','desc').limit(100) : [];
    const now = Date.now();
    res.set('Cache-Control','no-store').json({
      now,status:row.status,rider:row.rider,verifiedHandover:Boolean(row.delivery_code),
      pickupCode:pickupCode(actor,row.kind,row.status,row.pickup_code),
      deliveryCode:moving && actor.role==='customer' ? row.delivery_code : undefined,
      tracking:moving && actor.role!=='shop' ? snapshot(row,pin,now) : null,
      messages:messages.reverse(),
    });
  });
  router.post('/orders/:id/tracking/update',signedIn,async (req,res)=>{
    await update(db,currentActor(res),uuid.parse(req.params.id),updateSchema.parse(req.body));
    res.sendStatus(204);
  });
  return router;
}
