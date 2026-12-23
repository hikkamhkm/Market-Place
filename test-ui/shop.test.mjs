import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { orderFixture } from '../backend/api/test/order-fixtures.mjs';
import { hashPassword } from '../backend/api/dist/identity/password.js';

test('shop dashboard exposes its own stock and packing queue without dispatch controls or delivery address', async (t) => {
  const { db, origin, manager, otherManager, place, quote, stockRow } = await orderFixture(t, 'shop');
  const password = randomUUID();
  await db('users').whereIn('id', [manager.id, otherManager.id]).update({ password_hash: await hashPassword(password) });
  const created = await place(await quote());
  assert.equal(created.status, 201);

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  async function signIn(email) {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    page.setDefaultTimeout(12000);
    await page.goto(`${origin}/shop/`);
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    return page;
  }

  const outsider = await signIn(otherManager.email);
  await outsider.getByText('No orders in this queue.', { exact: true }).waitFor();
  await outsider.getByRole('button', { name: 'Inventory', exact: true }).click();
  await outsider.getByText('No inventory location is assigned.', { exact: true }).waitFor();
  await outsider.getByRole('button', { name: 'Vendor accounts', exact: true }).click();
  await outsider.getByText('No owner accounts available.', { exact: false }).waitFor();
  assert.equal(await outsider.getByRole('combobox', { name: 'Shop', exact: true }).count(), 0);

  const page = await signIn(manager.email);
  await page.getByRole('button', { name: new RegExp(created.data.order.id.slice(0, 8)) }).click();
  await page.getByRole('button', { name: 'Start packing' }).click();
  await page.getByRole('button', { name: 'Mark ready' }).click();
  await page.getByText('Order is ready for pickup.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Assign rider' }).count(), 0);
  assert.equal(await page.getByText('Private delivery address', { exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Inventory', exact: true }).click();
  await page.locator('summary').filter({ hasText: 'Test rice' }).click();
  await page.getByLabel('Stock adjustment').fill('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('4 available · 1 reserved', { exact: true }).waitFor();
  assert.equal((await stockRow()).on_hand, 5);

  await page.getByRole('link', { name: 'Admin Dashboard', exact: true }).click();
  await page.getByText('This dashboard requires an admin account.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Partner shops', exact: true }).count(), 0);
  await page.getByRole('link', { name: 'Open Shop Owner Dashboard', exact: true }).click();
  await page.getByRole('heading', { name: 'Packing queue', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Vendor accounts', exact: true }).click();
  await page.getByRole('combobox', { name: 'Shop', exact: true }).waitFor();
  await page.getByText('Business profile and staff', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Manage stock, products and pricing' }).first().waitFor();
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await page.getByRole('button', { name: 'Log in', exact: true }).waitFor();
});
