import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { orderFixture } from '../backend/api/test/order-fixtures.mjs';
import { hashPassword } from '../backend/api/dist/identity/password.js';

test('rider app shows assigned orders and records pickup and cash delivery', async (t) => {
  const webRoot = fileURLToPath(new URL('../apps/rider-mobile/dist', import.meta.url));
  const { db, origin, customer, rider, otherRider, admin, quote, place, action, request, stockRow } =
    await orderFixture(t, 'warehouse', 2, { webRoot });
  const password = randomUUID();
  await db('users').whereIn('id', [rider.id, otherRider.id]).update({ password_hash: await hashPassword(password) });
  const created = await place(await quote());
  assert.equal(created.status, 201);
  const order = created.data.order;
  assert.equal((await action(order.id, 'start-packing', admin)).status, 200);
  assert.equal((await action(order.id, 'mark-ready', admin)).status, 200);
  assert.equal((await action(order.id, 'assignment', admin, { riderId: rider.id, reason: 'Dispatch approved' })).status, 200);

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  async function signIn(email) {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    page.setDefaultTimeout(12000);
    await page.goto(origin);
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    return page;
  }

  const outsider = await signIn(otherRider.email);
  await outsider.getByText('No active assignments.', { exact: true }).waitFor();
  const page = await signIn(rider.email);
  await page.getByRole('button', { name: `Open assignment #${order.id.slice(0, 8)}`, exact: true }).click();
  await page.getByText('Pickup · Test pickup', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to assignments', exact: true }).click();
  await page.getByRole('button', { name: `Open assignment #${order.id.slice(0, 8)}`, exact: true }).click();
  await page.getByRole('button', { name: 'Record pickup', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm pickup', exact: true }).click();
  await page.context().grantPermissions(['geolocation'], { origin });
  const position = { latitude: 7.72, longitude: 81.67 };
  await page.context().setGeolocation(position);
  const tracked = page.waitForResponse(r => r.url().endsWith('/tracking/update') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Share GPS with customer and dispatch' }).click();
  assert.equal((await tracked).status(), 204);
  const tracking = () => request('/orders/' + order.id + '/tracking', { token: customer.token });
  assert.deepEqual((await tracking()).data.tracking.position, position);
  for (const name of ['Report delay', 'Heavy rain', '5 min', 'Send delay request']) {
    await page.getByRole('button', { name, exact: true }).click();
  }
  await page.getByText(/Heavy rain · 5 min · pending/).waitFor();
  assert.deepEqual((await tracking()).data.messages, []);
  await page.getByRole('button', { name: 'Mark delivered', exact: true }).click();
  await page.getByLabel('Recipient name').fill('Customer');
  await page.getByRole('button', { name: 'Confirm cash and delivery', exact: true }).click();
  await page.getByText('Delivery and cash collection recorded.', { exact: true }).waitFor();
  await page.getByText(/Cash collected/).waitFor();
  assert.equal(await page.getByText('Delivery · Private delivery address', { exact: true }).count(), 0);
  assert.equal((await request(`/orders/${order.id}`, { token: customer.token })).data.order.status, 'delivered');
  assert.equal((await tracking()).data.tracking, null);
  assert.equal((await stockRow()).on_hand, 1);
});
