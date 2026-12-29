import assert from 'node:assert/strict';
import {test} from 'node:test';
import {orderFixture} from './order-fixtures.mjs';
import {announceDeals} from '../dist/catalog/offers.js';
import sharp from 'sharp';

async function setup(t) {
  const f = await orderFixture(t, 'shop', 20);
  const {request,db,locationId,productId,areaId,admin,manager,customer} = f;
  f.cleanup(async () => {
    const offers = db('offers').where({location_id:locationId});
    await db('offer_redemptions').whereIn('offer_id',offers.clone().select('id')).delete();
    await offers.clone().update({previous_id:null});
    await offers.delete();
  });
  const post = (path,actor,body) => request(path,{method:'POST',token:actor.token,body});
  const submit = (values={}, actor=manager) => post('/shop/offers',actor,{
    locationId,productId,title:'Rice flash sale',kind:'percent',amount:20,customerLimit:2,quantityLimit:4,
    startsAt:new Date(Date.now()-60000).toISOString(),endsAt:new Date(Date.now()+3600000).toISOString(),...values,
  });
  const review = (id,action='approve',actor=admin) => post('/admin/offers/'+id,actor,{action,reason:'Checked price'});
  const live = async () => (await request('/offers?locationId='+locationId)).data.offers;
  const cart = (quantity=1,code) => ({locationId,areaId,items:[{productId,quantity}],code});
  const price = (quantity,code,actor=customer) => post('/checkout/quote',actor,cart(quantity,code));
  const order = (quote,quantity,code) => ({...cart(quantity,code),quoteVersion:quote.quoteVersion,
    deliveryAddress:'Private delivery address',contactPhone:'+94701234567'});
  return {...f,submit,review,live,price,order};
}

test('promotions are scoped, reviewed, scheduled, revised, audited and rechecked at checkout',async t=>{
  const f=await setup(t);
  assert.equal((await f.submit({},f.otherManager)).status,404);
  assert.equal((await f.submit({originalMinor:99000})).status,400);
  const {id}=(await f.submit()).data;
  assert.deepEqual(await f.live(),[]);
  assert.equal((await f.review(id,'approve',f.manager)).status,403);
  assert.equal((await f.review(id)).status,204);
  await f.db('customer_preferences').insert({customer_id:f.customer.id,marketing:true});
  await f.db('favourite_shops').insert({customer_id:f.customer.id,location_id:f.locationId});
  await announceDeals(f.db);
  await announceDeals(f.db);
  assert.equal((await f.db('notifications').where({user_id:f.customer.id}).where('message','like','%Rice flash sale%')).length,1);
  assert.equal((await f.db('notifications').where({user_id:f.otherCustomer.id})).length,0);
  assert.equal((await f.live())[0].priceMinor,16800);
  const dashboard=await f.request('/admin/offers',{token:f.admin.token});
  assert.ok(dashboard.data.items.some(item=>item.id===id && item.displayStatus==='active'));
  const other=(await f.submit()).data.id;
  assert.equal((await f.review(other)).status,409);
  assert.equal((await f.review(other,'reject')).status,204);
  const quote=(await f.price()).data.quote;
  assert.deepEqual([quote.originalMinor,quote.discountMinor,quote.totalMinor],[21000,4200,29300]);
  const next=(await f.submit({previousId:id,kind:'fixed',amount:500,
    startsAt:new Date(Date.now()+600000).toISOString()})).data.id;
  assert.deepEqual(await f.live(),[]);
  assert.equal((await f.place(f.order(quote))).data.error.code,'QUOTE_CHANGED');
  assert.equal((await f.review(next)).status,204);
  assert.deepEqual(await f.live(),[]);
  await f.db('offers').where({id:next}).update({starts_at:new Date(Date.now()-60000)});
  assert.equal((await f.live())[0].priceMinor,20500);
  await f.db('offers').where({id:next}).update({ends_at:new Date(Date.now()-1000)});
  assert.deepEqual(await f.live(),[]);
  assert.ok(await f.db('admin_audit_events').where({entity_id:id,action:'offer_approved'}).first());
});

test('offer banners are private before approval and expire with the offer',async t=>{
  const f=await setup(t);
  const banner=(await sharp({create:{width:1200,height:420,channels:3,background:'#054293'}})
    .png().toBuffer()).toString('base64');
  assert.equal((await f.submit({banner:'bm90YW5pbWFnZQ=='})).status,400);
  const {id}=(await f.submit({banner})).data;
  const url=f.origin+'/api/v1/offers/'+id+'/banner';
  assert.equal((await fetch(url)).status,404);
  assert.equal((await f.review(id)).status,204);
  const response=await fetch(url);
  assert.equal(response.headers.get('content-type'),'image/webp');
  assert.ok((await response.arrayBuffer()).byteLength<=200000);
  await f.db('offers').where({id}).update({ends_at:new Date(Date.now()-1000)});
  assert.equal((await fetch(url)).status,404);
});

test('last discounted unit can only be reserved once and checkout accepts a new destination pin',async t=>{
  const f=await setup(t);
  const {id}=(await f.submit({customerLimit:1,quantityLimit:1})).data;
  assert.equal((await f.review(id)).status,204);
  const body={...f.order((await f.price()).data.quote),latitude:7.7,longitude:81.6};
  assert.equal((await f.place({...body,longitude:undefined})).status,400);
  const attempts=await Promise.all([f.place(body),f.place(body,f.otherCustomer)]);
  assert.deepEqual(attempts.map(a=>a.status).sort(),[201,409]);
  const order=attempts.find(a=>a.status===201).data.order;
  const destination=await f.db('order_destinations').where({order_id:order.id}).first();
  assert.equal(Number(destination.latitude),7.7);
  assert.deepEqual(await f.live(),[]);
  assert.equal((await f.price()).data.quote.totalMinor,33500);
  assert.equal((await f.db('offer_redemptions').where({offer_id:id})).length,1);
});

test('coupon minimums, single use, delivery fees, BOGO pairs and price change safeguards',async t=>{
  const f=await setup(t);
  const first=(await f.submit({kind:'delivery',amount:0,code:'SHIP',minimumMinor:40000,customerLimit:4})).data.id;
  assert.equal((await f.review(first)).status,204);
  assert.equal((await f.price(1,'SHIP')).status,409);
  const quote=(await f.price(2,'ship')).data.quote;
  assert.deepEqual([quote.originalFeeMinor,quote.feeMinor,quote.discountMinor],[12500,0,12500]);
  assert.equal((await f.place(f.order(quote,2,'SHIP'))).status,201);
  assert.equal((await f.price(2,'SHIP')).status,409);
  const second=(await f.submit({previousId:first,kind:'bogo',amount:0})).data.id;
  assert.equal((await f.review(second)).status,204);
  assert.equal((await f.price(2)).data.quote.subtotalMinor,21000);
  const key={location_id:f.locationId,product_id:f.productId};
  const update=await f.request('/staff/locations/'+f.locationId+'/products/'+f.productId,
    {token:f.manager.token,method:'PATCH',body:{priceMinor:26000}});
  assert.equal(update.status,200);
  assert.equal((await f.db('offer_price_baselines').where(key).first()).price_minor,21000);
  assert.deepEqual(await f.live(),[]);
  const inflated=(await f.submit({previousId:second})).data.id;
  assert.equal((await f.review(inflated)).status,409);
});
