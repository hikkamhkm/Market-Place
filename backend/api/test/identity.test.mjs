import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { integration } from './support.mjs';
import { resetPassword } from '../dist/identity/identity.js';

test('MySQL identity supports registration, mobile and browser sessions, expiry, and sign out', async (t) => {
  const { db, request, origin, cleanup } = await integration(t);
  const account = { email: `${randomUUID()}@example.test`, password: randomUUID(), name: 'Test customer' };
  const registration = await request('/auth/register', { method: 'POST', body: account });
  assert.equal(registration.status, 201);
  const user = registration.data.user;
  cleanup(() => db('users').where({ id: user.id }).delete());
  assert.equal(user.role, 'customer');
  const row = await db('users').where({ id: user.id }).first();
  assert.match(row.password_hash, /^scrypt-v1:/);
  assert.ok(!JSON.stringify(registration.data).includes(account.password));
  assert.equal((await request('/auth/register', { method: 'POST', body: { ...account, role: 'admin' } })).status, 400);
  assert.equal((await request('/auth/me')).status, 401);

  const mobile = await request('/auth/login', {
    method: 'POST', body: { email: account.email, password: account.password, client: 'mobile' },
  });
  assert.equal(mobile.status, 200);
  const token = mobile.data.token;
  assert.deepEqual((await request('/auth/me', { token })).data.user, user);
  const session = await db('sessions').where({ user_id: user.id }).first();
  assert.notEqual(session.token_hash, token);
  await db('sessions').where({ user_id: user.id }).update({ expires_at: new Date(1) });
  assert.equal((await request('/auth/me', { token })).status, 401);

  const webLogin = { email: account.email, password: account.password, client: 'web' };
  assert.equal((await request('/auth/login', { method: 'POST', body: webLogin })).status, 403);
  const web = await request('/auth/login', { method: 'POST', body: webLogin, headers: { Origin: origin } });
  assert.equal(web.status, 200);
  assert.equal(web.data.token, undefined);
  const setCookie = web.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  const cookie = setCookie.split(';')[0];
  assert.equal((await request('/auth/me', { headers: { cookie } })).status, 200);
  assert.equal((await request('/auth/logout', { method: 'POST', headers: { cookie } })).status, 403);
  assert.equal((await request('/auth/logout', { method: 'POST', headers: { cookie, Origin: origin } })).status, 204);
  assert.equal((await request('/auth/me', { headers: { cookie } })).status, 401);

  const beforeReset = await request('/auth/login', {
    method: 'POST', body: { ...webLogin, client: 'mobile' },
  });
  assert.equal(beforeReset.status, 200);
  const password = randomUUID();
  await resetPassword(db, { email: account.email.toUpperCase(), password });
  assert.equal((await request('/auth/me', { token: beforeReset.data.token })).status, 401);
  assert.equal((await request('/auth/login', {
    method: 'POST', body: { ...webLogin, client: 'mobile' },
  })).status, 401);
  assert.equal((await request('/auth/login', {
    method: 'POST', body: { ...webLogin, password, client: 'mobile' },
  })).status, 200);
});
