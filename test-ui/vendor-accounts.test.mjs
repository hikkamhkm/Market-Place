import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {orderFixture} from '../backend/api/test/order-fixtures.mjs';
import {hashPassword} from '../backend/api/dist/identity/password.js';

test('shop owner requests a payout and platform admin verifies, approves and records payment',async t=>{
  const f=await orderFixture(t,'shop');
  const password=randomUUID();
  await f.db('users').whereIn('id',[f.manager.id,f.admin.id]).update({password_hash:await hashPassword(password)});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  t.after(()=>browser.close());
  async function login(actor) {
    const page=await browser.newPage();
    page.setDefaultTimeout(15000);
    page.on('dialog',d=>d.accept());
    await page.goto(f.origin+(actor.id===f.manager.id?'/shop/':'/admin/'));
    await page.getByLabel('Email address').fill(actor.email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button',{name:'Log in',exact:true}).click();
    await page.getByRole('button',{name:'Vendor accounts'}).click();
    await page.getByText('Outstanding earnings',{exact:false}).waitFor();
    return page;
  }
  async function save(page,label){
    const button=page.getByRole('button',{name:label,exact:true});
    const form=button.locator('..');
    if(await form.locator('[name=reason]').count()) await form.locator('[name=reason]').fill('Checked');
    const response=page.waitForResponse(r=>r.url().endsWith('/finance'));
    await button.click();
    assert.equal((await response).status(),204);
    await page.getByText('Saved.',{exact:true}).waitFor();
    await page.getByText('Outstanding earnings',{exact:false}).waitFor();
  }
  const finance='Payout accounts and payment history';
  const shop=await login(f.manager);
  await shop.getByText(finance).click();
  await shop.getByLabel('Account holder').fill('Owner');
  await shop.getByLabel('Provider reference').fill('acct_demo');
  await shop.getByLabel('Last four digits').fill('0102');
  await save(shop,'Add payout account');
  const admin=await login(f.admin);
  await admin.getByText(finance).click();
  await save(admin,'Confirm account verification');
  await admin.getByText('Commissions and order earnings').click();
  await admin.getByLabel('Rate',{exact:true}).fill('1000');
  await save(admin,'Set rate for future deliveries');
  const id=(await f.place(await f.quote())).data.order.id;
  for(const [name,actor,body] of [['start-packing',f.manager],['mark-ready',f.manager],
    ['assignment',f.admin,{riderId:f.rider.id,reason:'Available'}],['pickup',f.rider],
    ['deliver',f.rider,{recipientName:'Test',cashCollected:true}]]) {
    assert.equal((await f.action(id,name,actor,body)).status,200);
  }
  async function reload(page){
    await page.reload();
    await page.getByRole('button',{name:'Vendor accounts'}).click();
    await page.getByText(finance).click();
  }
  await reload(shop);
  await shop.getByLabel('First day in UTC').fill(new Date().toISOString().slice(0,10));
  await save(shop,'Request payout');
  await reload(admin);
  await save(admin,'Record as approved');
  await admin.getByText(finance).click();
  await admin.getByLabel('Completed external transfer reference').fill(randomUUID());
  await save(admin,'Record as paid');
  const payout=await f.db('vendor_payouts').where({location_id:f.locationId}).first();
  assert.equal(payout.status,'paid');
  assert.equal(Number(payout.amount_minor),18900);
});
