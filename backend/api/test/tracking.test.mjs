import {checkDispatch} from '../dist/admin/alerts.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orderFixture } from './order-fixtures.mjs';

async function ready(t) {
  const f = await orderFixture(t,'shop');
  const {customer,admin,manager,rider,place,quote,action,request}=f;
  const placed=await place(await quote());
  assert.equal(placed.status,201);
  const id=placed.data.order.id;
  const route='/orders/'+id+'/tracking';
  const get=actor=>request(route,{token:actor.token});
  const post=(actor,body)=>request(route+'/update',{token:actor.token,method:'POST',body});
  const step=(name,actor,body)=>action(id,name,actor,body);
  assert.equal((await post(customer,{type:'enable'})).status,204);
  assert.equal((await step('start-packing',manager)).status,200);
  assert.equal((await step('mark-ready',manager)).status,200);
  assert.equal((await step('assignment',admin,{riderId:rider.id,reason:'Test route'})).status,200);
  const pickup=(await get(manager)).data.pickupCode;
  assert.match(pickup,/^\d{6}$/);
  return {...f,id,get,post,step,pickup};
}

test('dispatch codes, tracking privacy, nearby notice, delay review and completion',async t=>{
  const {db,id,manager,otherManager,customer,otherCustomer,admin,rider,otherRider,get,post,step,pickup,stockRow}=await ready(t);
  for(const actor of [otherManager,otherCustomer,otherRider]) assert.equal((await get(actor)).status,404);
  for(const actor of [admin,customer,rider]) assert.equal((await get(actor)).data.pickupCode,undefined);
  assert.equal((await get(customer)).data.tracking,null);
  assert.equal((await step('pickup',rider)).status,422);
  assert.equal((await step('pickup',rider,{otp:'000000'})).status,422);
  assert.equal((await stockRow()).reserved,1);
  assert.equal((await step('pickup',rider,{otp:pickup})).status,200);
  assert.ok(await db('notifications').where({user_id:manager.id}).where('message','like','%collected the order%').first());
  const {tracking,deliveryCode}= (await get(customer)).data;
  assert.equal(tracking.deadline-tracking.start,900000);
  assert.match(deliveryCode,/^\d{6}$/);
  for(const actor of [rider,manager,admin]) assert.equal((await get(actor)).data.deliveryCode,undefined);

  const pin={latitude:7.72,longitude:81.67};
  await db('order_destinations').insert({order_id:id,...pin});
  const gps={type:'gps',...pin,timestamp:Date.now()};
  assert.equal((await post(otherRider,gps)).status,404);
  assert.equal((await post(customer,gps)).status,403);
  assert.equal((await post(rider,gps)).status,204);
  assert.equal((await post(rider,{...gps,timestamp:Date.now()})).status,204);
  assert.equal((await get(customer)).data.tracking.nearby,true);
  assert.equal((await get(manager)).data.tracking,null);
  assert.equal((await db('notifications').where({user_id:customer.id}).where('message','like','%rider is nearby%')).length,1);
  await db('delivery_tracking').where({order_id:id}).update({observed_at:new Date(Date.now()-61000)});
  const stale=(await get(customer)).data.tracking;
  assert.equal(stale.stale,true);
  assert.equal(stale.position,null);

  const delay={type:'delay',reason:'Traffic',minutes:10,message:'Stopped at lights'};
  assert.equal((await post(rider,delay)).status,204);
  assert.equal((await post(rider,delay)).status,409);
  const afterDeadline=new Date(tracking.deadline+1000);
  await checkDispatch(db,afterDeadline);
  await checkDispatch(db,afterDeadline);
  const alerts=await db('notifications').where({user_id:admin.id}).where('message','like','%Delivery overdue%');
  assert.equal(alerts.length,1);
  assert.match(alerts[0].message,/GPS unavailable.*Delay needs a decision/);
  assert.equal((await post(admin,{type:'chat',message:'Park safely'})).status,204);
  assert.deepEqual((await get(customer)).data.messages,[]);
  const messages=(await get(rider)).data.messages;
  assert.equal(messages.at(-1).message,'Park safely');
  const decision={type:'decision',id:String(messages[0].id),approve:true,message:'OK'};
  assert.equal((await post(manager,decision)).status,403);
  const results=await Promise.all([post(admin,decision),post(admin,decision)]);
  assert.deepEqual(results.map(x=>x.status).sort(),[204,409]);
  assert.equal((await get(customer)).data.tracking.deadline,tracking.deadline+600000);
  const proof={recipientName:'Test',cashCollected:true};
  assert.equal((await step('deliver',rider,proof)).status,422);
  assert.equal((await step('deliver',rider,{...proof,otp:deliveryCode})).status,200);
  assert.equal((await post(rider,gps)).status,409);
  assert.equal((await get(customer)).data.tracking,null);
  const row=await db('delivery_tracking').where({order_id:id}).first();
  assert.equal(row.latitude,null);
  assert.equal(row.delivery_code,null);
});

test('pickup attempts are throttled and failed delivery revokes location and rotates delivery code',async t=>{
  const {db,id,rider,customer,admin,step,get,pickup}=await ready(t);
  for(let i=0;i<5;i++) assert.equal((await step('pickup',rider,{otp:'000000'})).status,422);
  assert.equal((await step('pickup',rider,{otp:pickup})).status,429);
  await db('delivery_tracking').where({order_id:id}).update({last_attempt:new Date(Date.now()-301000)});
  assert.equal((await step('pickup',rider,{otp:pickup})).status,200);
  const previous=(await get(customer)).data.deliveryCode;
  assert.equal((await step('fail-delivery',rider,{reason:'Customer unavailable'})).status,200);
  assert.equal((await get(customer)).data.tracking,null);
  assert.equal((await step('retry-delivery',admin,{reason:'Customer available'})).status,200);
  assert.notEqual((await get(customer)).data.deliveryCode,previous);
});
