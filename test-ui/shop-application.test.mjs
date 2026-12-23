import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { fixtureActor, integration } from '../backend/api/test/support.mjs';
import { hashPassword } from '../backend/api/dist/identity/password.js';

test('shop owners apply, stay inactive during review, and receive their shop after admin approval', async (t) => {
  const context = await integration(t);
  const { db, origin, request, cleanup } = context;
  const admin = await fixtureActor(context, 'admin');
  const outsider = await fixtureActor(context, 'shop');
  const password = randomUUID();
  await db('users').where({ id: admin.id }).update({ password_hash: await hashPassword(password) });

  const draft = {
    documents:Object.fromEntries(['identity','registration','address','payout'].map(kind=>[kind,{ref:'test_'+kind}])),
    name: 'New shop owner', email: `${randomUUID()}@example.test`, password,
    shopName: `Test shop ${randomUUID()}`, pickupAddress: '15 Market Road',
  };
  const rejected = { ...draft, email: `${randomUUID()}@example.test`, shopName: 'Declined test shop' };
  cleanup(async () => {
    for (const { id } of await db('users').whereIn('email', [draft.email, rejected.email])) {
      const locations = await db('location_memberships').where({ user_id: id }).pluck('location_id');
      await db('shop_applications').where({ user_id: id }).delete();
      await db('location_memberships').where({ user_id: id }).delete();
      if (locations.length) await db('locations').whereIn('id', locations).delete();
      await db('users').where({ id }).delete();
    }
  });

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const shopPage = await browser.newPage();
  shopPage.setDefaultTimeout(15000);
  await shopPage.goto(origin + '/shop/');
  await shopPage.getByRole('button', { name: 'Create account', exact: true }).click();
  for (const [label, value] of [
    ['Owner name', draft.name], ['Shop name', draft.shopName], ['Pickup address', draft.pickupAddress],
    ['Email address', draft.email], ['Password', password],
  ]) await shopPage.getByLabel(label).fill(value);
  for(const [kind,doc] of Object.entries(draft.documents)) await shopPage.getByLabel(kind+' reference').fill(doc.ref);
  await shopPage.getByRole('button', { name: 'Submit application' }).click();
  await shopPage.getByText(/Application sent/).waitFor();

  async function logIn(page, email) {
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
  }
  await logIn(shopPage, draft.email);
  await shopPage.getByText(/awaiting admin approval/).waitFor();

  const owner = await db('users').where({ email: draft.email }).first();
  const review = `/admin/shop-applications/${owner.id}/review`;
  const approve = { method: 'POST', body: { version:1,decision: 'approved', reason:'Verified details' } };
  assert.equal((await request('/admin/shop-applications', { token: outsider.token })).status, 403);
  assert.equal((await request(review, { ...approve, token: outsider.token })).status, 403);
  assert.equal((await request('/auth/shop-applications', {
    method: 'POST', body: draft, headers: { Origin: origin },
  })).status, 409);
  assert.equal((await request('/auth/shop-applications', {
    method: 'POST', body: rejected, headers: { Origin: origin },
  })).status, 201);

  const adminPage = await browser.newPage();
  adminPage.setDefaultTimeout(15000);
  await adminPage.goto(origin + '/admin/');
  await logIn(adminPage, admin.email);
  await adminPage.getByRole('button', { name: 'Review applications' }).click();
  const row = adminPage.locator('li').filter({ hasText: draft.email });
  await row.getByText('Review documents and history').click();
  for (const kind of Object.keys(draft.documents)) {
    await row.getByRole('button',{name:'Verify '+kind,exact:true}).click();
    await row.getByText(new RegExp(kind+' .*verified')).waitFor();
  }
  adminPage.once('dialog', dialog => dialog.accept('Verified details'));
  await row.getByRole('button', { name: 'Approve', exact: true }).click();
  await adminPage.getByText('Shop owner approved.', { exact: true }).waitFor();
  assert.equal((await request(review, { ...approve, token: admin.token })).status, 204);
  assert.equal((await db('location_memberships').where({ user_id: owner.id })).length, 1);

  await adminPage.locator('li').filter({hasText:rejected.email}).getByText('Review documents and history').click();
  adminPage.once('dialog', (dialog) => dialog.accept('Please correct address'));
  await adminPage.locator('li').filter({ hasText: rejected.email }).getByRole('button', { name: 'Decline' }).click();
  await adminPage.getByText('Application declined.', { exact: true }).waitFor();
  const denied = await request('/auth/login', {
    method: 'POST', body: { email: rejected.email, password, client: 'mobile' },
  });
  assert.equal(denied.data.error.code, 'SHOP_REJECTED');

  await logIn(shopPage, draft.email);
  await shopPage.getByRole('button', { name: 'Inventory', exact: true }).click();
  await shopPage.getByRole('heading', { name: draft.shopName, exact: true }).waitFor();
  const reviewed = await db('shop_applications').where({ user_id: owner.id }).first();
  assert.equal(reviewed.reviewed_by, admin.id);
});
