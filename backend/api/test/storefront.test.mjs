import {test} from 'node:test';
import assert from 'node:assert/strict';
import {orderFixture} from './order-fixtures.mjs';
import {isOpen} from '../dist/catalog/storefront.js';
import {randomUUID} from 'node:crypto';

test('Sri Lanka opening times handle overnight closing on the following weekday',()=>{
  const hours={days:[1],opens:'22:00',closes:'03:00'};
  assert.equal(isOpen(hours,new Date('2026-12-21T16:29:00Z')),false);
  assert.equal(isOpen(hours,new Date('2026-12-21T16:30:00Z')),true);
  assert.equal(isOpen(hours,new Date('2026-12-21T20:30:00Z')),true);
  assert.equal(isOpen(hours,new Date('2026-12-21T21:30:00Z')),false);
});

test('only reviewed branding becomes visible and checkout enforces the approved coverage',async t=>{
  const f=await orderFixture(t,'shop');
  const post=(url,body,actor)=>f.request(url,{method:'POST',token:actor.token,body});
  const store=async()=> (await f.request('/storefront')).data.stores.find(s=>s.id===f.locationId);
  const path='/branding/'+f.locationId;
  const settings={theme:'rose',slogan:'Shop fresh',aliases:'Local',opens:'00:00',closes:'00:00',
    days:[0,1,2,3,4,5,6],areaIds:[f.areaId],latitude:7.72,longitude:81.7,radiusKm:4};
  const submit=(overrides={},actor=f.manager)=>post(path,{settings:{...settings,...overrides}},actor);
  const review=(id,status,actor=f.admin)=>post('/branding/'+id+'/review',{status,reason:'Review'},actor);
  assert.equal((await submit({},f.otherManager)).status,404);
  assert.equal((await submit({areaIds:[randomUUID()]})).status,409);
  assert.equal((await post(path,{settings,logo:'bm90YW5pbWFnZQ=='},f.manager)).status,400);
  const draft=await submit();
  assert.equal(draft.status,201);
  assert.equal((await submit()).status,409);
  assert.notEqual((await store()).slogan,settings.slogan);
  assert.equal((await review(draft.data.id,'approved',f.manager)).status,403);
  const queues=await f.request('/admin/approval-center',{token:f.admin.token});
  assert.ok(queues.data.branding>0);
  assert.equal((await review(draft.data.id,'approved')).status,204);
  assert.equal((await review(draft.data.id,'approved')).status,409);
  assert.equal((await store()).theme,'rose');
  const quote=pin=>post('/checkout/quote',{locationId:f.locationId,areaId:f.areaId,
    items:[{productId:f.productId,quantity:1}],...pin},f.customer);
  assert.equal((await quote({})).status,422);
  assert.equal((await quote({latitude:9,longitude:81.7})).status,422);
  assert.equal((await quote({latitude:7.72,longitude:81.7})).status,200);
  const next=await submit({days:[],slogan:'Closed today'});
  assert.equal((await store()).slogan,settings.slogan);
  assert.equal((await review(next.data.id,'rejected')).status,204);
  assert.equal((await store()).open,true);
  const closed=await submit({days:[]});
  assert.equal((await review(closed.data.id,'approved')).status,204);
  assert.equal((await quote({latitude:7.72,longitude:81.7})).status,409);
});
