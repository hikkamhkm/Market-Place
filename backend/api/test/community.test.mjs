import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {orderFixture} from './order-fixtures.mjs';
import {sendStockAlerts} from '../dist/vendors/community.js';

function client(f) {
  return (actor,path,body)=>f.request(path,{token:actor?.token,...(body&&{method:'POST',body})});
}

test('community preferences, default addresses, shop isolation, daily views and stock notifications',async t=>{
  const f=await orderFixture(t,'shop',9);
  const {customer,otherCustomer,manager,otherManager,locationId,areaId,productId}=f;
  const call=client(f);
  const save=body=>call(customer,'/community',body);
  const address={action:'address',label:'Home',address:'Test address',phone:'+94701234567',areaId,isDefault:true};
  assert.equal((await save({...address,latitude:7})).status,400);
  const first=await save(address);
  assert.equal(first.status,200);
  const remove={action:'deleteAddress',id:first.data.addresses[0].id};
  assert.equal((await call(otherCustomer,'/community',remove)).status,404);
  await save({...address,label:'Office',latitude:7,longitude:81});
  await save({action:'marketing',enabled:true});
  const prefs=(await save({action:'favourite',locationId,enabled:true})).data;
  assert.equal(prefs.marketing,true);
  assert.deepEqual(prefs.favourites,[locationId]);
  assert.deepEqual(prefs.addresses.filter(a=>a.isDefault).map(a=>a.label),['Office']);
  assert.deepEqual((await call(otherCustomer,'/community')).data,{addresses:[],marketing:false,favourites:[]});
  assert.equal((await save(remove)).data.addresses.length,1);
  assert.deepEqual((await save({action:'favourite',locationId,enabled:false})).data.favourites,[]);
  const shop='/vendors/community/'+locationId;
  assert.equal((await call(otherManager,shop)).status,404);
  assert.equal((await call(customer,shop)).status,403);
  for(let n=0;n<2;n++) assert.equal((await save({action:'view',locationId,productId})).status,204);
  const firstReport=(await call(manager,shop)).data;
  assert.equal(firstReport.metrics.views,1);
  assert.equal(firstReport.alerts[0].level,'Low');
  assert.equal((await call(manager,shop,{action:'thresholds',low:5,critical:5})).status,400);
  assert.equal((await call(manager,shop,{action:'thresholds',low:12,critical:9})).status,204);
  await sendStockAlerts(f.db,locationId);
  await sendStockAlerts(f.db,locationId);
  const notices=await f.db('notifications').where({user_id:manager.id}).where('message','like','Stock alert%');
  assert.equal(notices.length,1);
  assert.equal((await call(manager,shop)).data.alerts[0].level,'Critical');
});

test('verified reviews, complaint evidence, owner replies, sales metrics and audited moderation',async t=>{
  const f=await orderFixture(t,'shop');
  const {customer,otherCustomer,manager,otherManager,admin,locationId,rider}=f;
  const call=client(f);
  const id=(await f.place(await f.quote())).data.order.id;
  const path='/community/orders/'+id,shop='/vendors/community/'+locationId;
  const review={action:'review',quality:5,packaging:4,service:3,rider:1,comment:'Good'};
  const feed=async()=> (await f.request('/community/reviews/'+locationId)).data;
  assert.equal((await call(otherCustomer,path,review)).status,404);
  assert.equal((await call(customer,path,review)).status,409);
  for(const [action,actor,body] of [['start-packing',manager],['mark-ready',manager],
    ['assignment',admin,{riderId:rider.id,reason:'Test delivery'}],['pickup',rider],
    ['deliver',rider,{recipientName:'Test',cashCollected:true}]]) {
    assert.equal((await f.action(id,action,actor,body)).status,200);
  }
  const results=await Promise.all([call(customer,path,review),call(customer,path,review)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  const publicView=await feed();
  assert.equal(publicView.rating,4);
  assert.equal(publicView.count,1);
  const item=publicView.reviews[0];
  assert.equal(item.rider,undefined);
  assert.equal(item.orderId,undefined);
  const reply={action:'reply',id:item.id,text:'Thank you'};
  assert.equal((await call(otherManager,shop,reply)).status,404);
  assert.equal((await call(manager,shop,reply)).status,204);
  assert.equal((await feed()).reviews[0].reply,reply.text);
  const hide={action:'moderate',id:item.id,hidden:true,reason:'Review test'};
  assert.equal((await call(manager,'/admin/community',hide)).status,403);
  assert.equal((await call(admin,'/admin/community',hide)).status,204);
  assert.equal((await feed()).count,0);
  const report={action:'complaint',category:'Damaged product',description:'Torn bag'};
  const ticket=(await call(customer,path,report)).data.id;
  assert.equal((await call(customer,path,report)).status,409);
  const evidence=await sharp({create:{width:20,height:20,channels:3,background:'blue'}}).png().toBuffer();
  const upload=actor=>fetch(f.origin+'/api/v1/community/evidence/'+ticket,{method:'POST',body:evidence,
    headers:{Authorization:'Bearer '+actor.token,'Content-Type':'image/png'}});
  assert.equal((await upload(otherCustomer)).status,404);
  assert.equal((await upload(customer)).status,204);
  const photo=await fetch(f.origin+'/api/v1/admin/community/evidence/'+ticket,{headers:{Authorization:'Bearer '+admin.token}});
  assert.equal(photo.headers.get('content-type'),'image/webp');
  await photo.arrayBuffer();
  const decision={action:'resolve',id:ticket,status:'investigating',reason:'Checking packaging'};
  assert.equal((await call(admin,'/admin/community',decision)).status,204);
  const dashboard=(await call(manager,shop)).data;
  assert.equal(dashboard.metrics.sales,21000);
  assert.equal(dashboard.metrics.delivered,1);
  assert.equal(dashboard.complaints[0].evidence,undefined);
  assert.equal((await call(manager,shop,{action:'respond',id:ticket,text:'Reported to packer'})).status,204);
  assert.equal((await call(admin,'/admin/community',{...decision,status:'replacement'})).status,204);
  assert.equal((await call(admin,'/admin/community',decision)).status,409);
  assert.equal((await call(customer,path)).data.complaints[0].status,'replacement');
  assert.equal((await f.db('admin_audit_events').where({entity_id:ticket,action:'complaint_updated'})).length,2);
});
