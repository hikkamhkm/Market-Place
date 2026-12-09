import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { orderFixture } from '../backend/api/test/order-fixtures.mjs';
import { hashPassword } from '../backend/api/dist/identity/password.js';

test('customer app browses, confirms a COD quote, and safely retries checkout after a lost response', async (t) => {
  const webRoot = fileURLToPath(new URL('../apps/customer-mobile/dist', import.meta.url));
  const { origin, db, customer, stockRow, areaId } = await orderFixture(t, 'warehouse', 2, { webRoot });
  const password = randomUUID();
  await db('users').where({ id: customer.id }).update({ password_hash: await hashPassword(password) });

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(12000);
  const checkoutKeys = [];
  await page.route('**/api/v1/orders', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    checkoutKeys.push(route.request().headers()['idempotency-key']);
    if (checkoutKeys.length > 1) return route.continue();
    await route.fetch();
    return route.abort('connectionreset');
  });

  await page.goto(origin);
  assert.equal(await page.getByRole('link', { name: 'Admin Dashboard', exact: true }).getAttribute('href'), '/admin/');
  assert.equal(await page.getByRole('link', { name: 'Shop Owner Dashboard', exact: true }).getAttribute('href'), '/shop/');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.getByLabel('Email address').fill(customer.email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await page.getByRole('button', { name: 'Log in', exact: true }).waitFor();

  await page.getByRole('button', { name: 'Test warehouse', exact: true }).click();
  await page.getByRole('button', { name: 'Add Test rice', exact: true }).click();
  await page.getByRole('button', { name: 'Basket (1)', exact: true }).click();
  await page.getByLabel('Email address').fill(customer.email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.getByRole('button', { name: areaId, exact: true }).click();
  await page.getByLabel('Street address').fill('Test delivery address');
  await page.getByLabel('Contact phone').fill('+94701234567');
  await page.getByRole('button', { name: 'Review total', exact: true }).click();
  await page.getByText('Payment and total', { exact: true }).waitFor();
  await page.getByText('LKR 335.00', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Place order', exact: true }).click();
  await page.getByText(/If the connection was interrupted/).waitFor();
  await page.getByRole('button', { name: 'Place order', exact: true }).click();
  await page.getByText('Order history', { exact: true }).waitFor();
  await page.getByText('Cash due', { exact: false }).waitFor();
  assert.equal(checkoutKeys.length, 2);
  assert.ok(checkoutKeys[0]);
  assert.equal(checkoutKeys[0], checkoutKeys[1]);
  assert.equal((await stockRow()).reserved, 1);
  assert.equal((await db('orders').where({ customer_id: customer.id })).length, 1);
});
