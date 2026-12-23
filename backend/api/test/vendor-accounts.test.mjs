import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { orderFixture } from './order-fixtures.mjs';
import { fixtureActor, integration } from './support.mjs';
import { hashPassword } from '../dist/identity/password.js';

test('owner invites, restricts and removes staff without cross-shop access',async t=>{
  const f=await orderFixture(t,'shop');
  const path='/vendors/'+f.locationId;
  const team=body=>f.request(path+'/team',{method:'POST',token:f.manager.token,body});
  assert.equal((await f.request(path,{token:f.otherManager.token})).status,404);
  assert.equal((await team({action:'profile',legalName:'Cooperative',registration:'biz-1',district:'East',phone:'+94701234567'})).status,200);
  const password=randomUUID();
  await f.db('users').where({id:f.otherManager.id}).update({password_hash:await hashPassword(password)});
  const grant={role:'employee',pack:true,inventory:false};
  const invite=await team({action:'invite',email:f.otherManager.email,...grant});
  const token=f.otherManager.token;
  const accept=()=>f.request('/auth/accept-staff',{method:'POST',headers:{Origin:f.origin},
    body:{token:invite.data.token,email:f.otherManager.email,name:'Staff',password}});
  assert.equal((await accept()).status,204);
  assert.equal((await accept()).status,409);
  assert.equal((await f.request(path,{token})).status,404);
  const products='/staff/locations/'+f.locationId+'/products';
  assert.equal((await f.request(products,{token})).status,404);
  const id=(await f.place(await f.quote())).data.order.id;
  assert.equal((await f.action(id,'cancel',f.otherManager)).status,404);
  assert.equal((await f.action(id,'start-packing',f.otherManager)).status,200);
  assert.equal((await team({action:'update',id:f.otherManager.id,...grant,inventory:true,pack:false})).status,200);
  assert.equal((await f.request(products,{token})).status,200);
  assert.equal((await f.request('/orders/'+id,{token})).status,404);
  assert.equal((await team({action:'remove',id:f.otherManager.id})).status,200);
  assert.equal((await f.request(products,{token})).status,404);
  const view=await f.request(path,{token:f.manager.token});
  assert.equal(view.data.profile.legal_name,'Cooperative');
  assert.equal(view.data.staffEvents.length,4);
});

test('commission snapshots, manual adjustments, verified payout, concurrent reservation, failure and payment',async t=>{
  const f=await orderFixture(t,'shop');
  const path='/vendors/'+f.locationId;
  const view=async()=> (await f.request(path,{token:f.manager.token})).data;
  const reason='Test decision';
  const send=async (actor,body)=>(await f.request(path+'/finance',{method:'POST',token:actor.token,body})).status;
  const admin=body=>send(f.admin,{reason,...body});
  const vendor=body=>send(f.manager,body);
  const rate={action:'rule',kind:'percent',rate:1000};
  assert.equal(await vendor({...rate,reason}),403);
  assert.equal(await admin(rate),204);
  const orderId=(await f.place(await f.quote())).data.order.id;
  for(const [name,actor,body] of [['start-packing',f.manager],['mark-ready',f.manager],
    ['assignment',f.admin,{riderId:f.rider.id,reason}],['pickup',f.rider],['deliver',f.rider,{recipientName:'Test',cashCollected:true}]]) {
    assert.equal((await f.action(orderId,name,actor,body)).status,200);
  }
  assert.equal(await admin({...rate,kind:'fixed',rate:500}),204);
  assert.equal((await view()).outstanding,18900);
  const adjustment={action:'adjust',orderId,feeMinor:2000};
  assert.equal(await admin(adjustment),204);
  assert.equal(await vendor({action:'account',holder:'Test',providerRef:'acct_demo',lastFour:'1234'}),204);
  const accountId=(await view()).accounts[0].id;
  const request={action:'request',reason,accountId,cadence:'weekly',start:new Date().toISOString().slice(0,10)};
  assert.equal(await vendor(request),409);
  assert.equal(await admin({action:'verify',accountId}),204);
  assert.deepEqual((await Promise.all([vendor(request),vendor(request)])).sort(),[204,409]);
  assert.equal(await admin(adjustment),409);
  let payoutId=(await view()).payouts[0].id;
  const decide=(status,reference)=>admin({action:'decide',payoutId,status,reference});
  assert.equal(await decide('paid','early'),409);
  assert.equal(await decide('approved'),204);
  assert.equal(await decide('failed'),204);
  assert.equal(await vendor(request),204);
  payoutId=(await view()).payouts.find(p=>p.status==='pending').id;
  assert.equal(await decide('approved'),204);
  assert.equal(await decide('paid'),409);
  assert.equal(await decide('paid',randomUUID()),204);
  assert.equal(await decide('paid',randomUUID()),409);
  const result=await view();
  assert.equal(result.outstanding,0);
  assert.equal(Number(result.items[0].amount_minor),19000);
  assert.equal(result.adjustments.length,1);
  assert.equal(result.events.length,6);
});

test('verification gates approval, keeps rejected versions and blocks stale decisions',async t=>{
  const f=await integration(t);
  const admin=await fixtureActor(f,'admin');
  const email=randomUUID()+'@example.test',password=randomUUID();
  const docs=Object.fromEntries(['identity','registration','address','payout'].map(k=>[k,{ref:'doc_'+k}]));
  const draft={shopName:'New shop',pickupAddress:'Market road',email,password,documents:docs};
  const submit=(route,body)=>f.request('/auth/'+route,{method:'POST',headers:{Origin:f.origin},body});
  assert.equal((await submit('shop-applications',{...draft,name:'Applicant',documents:{...docs,identity:{ref:'doc_old',expiry:'2000-01-01'}}})).status,201);
  const {id}=await f.db('users').where({email}).first();
  f.cleanup(async()=>{
    await f.db('shop_applications').where({user_id:id}).delete();
    await f.db('users').where({id}).delete();
  });
  const base='/admin/shop-applications/'+id;
  const call=async (route,body)=>(await f.request(base+route,{token:admin.token,method:'POST',body})).status;
  const review=(decision,version=1)=>call('/review',{version,decision,reason:'Check ID'});
  assert.equal(await review('approved'),409);
  assert.equal(await call('/verify',{kind:'identity',version:1,status:'verified'}),409);
  assert.equal(await review('rejected'),204);
  assert.equal((await submit('resubmit-shop',draft)).status,409);
  assert.equal(await review('reopened'),204);
  assert.equal((await submit('resubmit-shop',draft)).status,204);
  assert.equal(await review('approved'),409);
  const history=await f.request(base+'/history',{token:admin.token});
  assert.equal(history.data.versions.length,2);
  assert.equal(history.data.documents.length,8);
  assert.equal(history.data.decisions.length,2);
});
