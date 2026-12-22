import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orderFixture } from './order-fixtures.mjs';
import { fixtureActor } from './support.mjs';

async function dispatch(t) {
  const f = await orderFixture(t,'warehouse',4);
  const draft = {locationId:f.locationId,areaId:f.areaId,items:[{productId:f.productId,quantity:2}]};
  const quote = await f.request('/checkout/quote',{method:'POST',token:f.customer.token,body:draft});
  const {id} = (await f.place({...await f.quote(),...draft,quoteVersion:quote.data.quote.quoteVersion})).data.order;
  for (const [name,actor,body] of [
    ['start-packing',f.admin],['mark-ready',f.admin],['assignment',f.admin,{riderId:f.rider.id,reason:'Available'}],['pickup',f.rider],
  ]) assert.equal((await f.action(id,name,actor,body)).status,200);
  return {...f,id};
}

test('partial return charges delivered units only, protects proof and reserves a replacement once',async t=>{
  const f = await dispatch(t);
  const item = {productId:f.productId,deliveredQuantity:1,returnedQuantity:1};
  const body = {recipientName:'Customer',cashCollected:true,collectedMinor:33500,deliveredItems:[item],notes:'Internal',photoUrl:'https://example.test/photo'};
  const deliver = overrides=>f.action(f.id,'deliver',f.rider,{...body,...overrides});
  assert.equal((await deliver({latitude:4})).status,400);
  assert.equal((await deliver({deliveredItems:[item,item]})).status,422);
  assert.equal((await deliver({collectedMinor:54500})).status,422);
  assert.equal((await deliver({})).status,200);
  const get = async actor=>(await f.request('/orders/'+f.id,{token:actor.token})).data.order;
  const order = await get(f.customer);
  assert.equal(order.deliveryAttempts.length,1);
  assert.equal(order.deliveryAttempts[0].notes,undefined);
  assert.equal(order.settlement.creditMinor,21000);
  assert.equal((await get(f.admin)).deliveryAttempts[0].notes,'Internal');
  const resolve = actor=>f.action(f.id,'settlement',actor,{reason:'Agreed',resolution:'replacement',restock:true});
  assert.equal((await resolve(f.rider)).status,403);
  assert.equal((await resolve(f.admin)).status,204);
  assert.equal((await resolve(f.admin)).status,409);
  const replacement = await f.db('orders').where({id:(await get(f.customer)).settlement.replacementId}).first();
  assert.equal(Number(replacement.total_minor),21000);
  assert.equal((await f.stockRow()).reserved,1);
  assert.ok((await f.request('/notifications',{token:f.customer.token})).data.items.length);
  assert.equal((await f.request('/notifications',{token:f.otherCustomer.token})).data.items.length,0);
});

test('two failures block dispatch and open an issue',async t=>{
  const f = await dispatch(t);
  for (const expected of [200,409]) {
    assert.equal((await f.action(f.id,'fail-delivery',f.rider,{reason:'Absent'})).status,200);
    assert.equal((await f.action(f.id,'retry-delivery',f.admin,{reason:'Reschedule'})).status,expected);
  }
  assert.ok(await f.db('admin_issues').where({entity_id:f.id,title:'Retry limit reached'}).first());
});

test('audit viewer can export but cannot change roles or dispatch',async t=>{
  const f = await orderFixture(t,'shop');
  const viewer = await fixtureActor(f,'admin');
  const path = '/admin/permissions/'+viewer.id;
  const change = token=>f.request(path,{token,method:'PATCH',body:{scope:'audit',reason:'Review'}});
  assert.equal((await change(f.admin.token)).status,204);
  assert.equal((await change(viewer.token)).status,403);
  for(let n=0;n<2;n++) assert.equal((await f.request('/orders',{token:viewer.token})).status,403);
  const result = await f.request('/admin/audit-events?download=json&result=denied&actor_id='+viewer.id,{token:viewer.token});
  assert.equal(result.status,200);
  assert.equal(result.data.items.length,3);
  assert.ok(await f.db('admin_issues').where({entity_id:viewer.id}).first());
  assert.equal((await f.request('/admin/performance',{token:f.manager.token})).data.items.length,1);
  assert.equal((await f.request('/admin/performance',{token:f.otherManager.token})).data.items.length,0);
});
