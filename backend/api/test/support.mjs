import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import { createApp } from '../dist/app.js';
import { connectDatabase } from '../dist/database.js';
import { migrations } from '../../database/tasks.mjs';

export async function integration(t, { webRoot } = {}) {
  const testUrl = process.env.TEST_DATABASE_URL;
  assert.ok(testUrl, 'Set TEST_DATABASE_URL to an isolated MySQL test schema.');
  const test = new URL(testUrl);
  assert.match(test.pathname, /_test$/, 'The test schema must end in _test.');
  if (process.env.DATABASE_URL) {
    const app = new URL(process.env.DATABASE_URL);
    assert.ok(test.hostname !== app.hostname || (test.port || '3306') !== (app.port || '3306') || test.pathname !== app.pathname,
      'Test and application database must differ.');
  }
  const db = connectDatabase(testUrl);
  const cleanup = [];
  let server;
  t.after(async () => {
    try {
      if (server?.listening) await new Promise((resolve) => server.close(resolve));
      for (const dispose of cleanup.reverse()) await dispose();
    } finally {
      await db.destroy();
    }
  });
  await db.migrate.latest(migrations);
  const app = webRoot ? express().use(express.static(webRoot)).use(createApp(db)) : createApp(db);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { method = 'GET', token, body, headers } = {}) {
    const response = await fetch(`${origin}/api/v1${path}`, {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, headers: response.headers, data: response.status === 204 ? null : await response.json() };
  }

  return { db, request, origin, cleanup: (dispose) => cleanup.push(dispose) };
}

export async function fixtureActor({ db, cleanup }, role) {
  const id = randomUUID();
  const email = `${id}@example.test`;
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  await db('users').insert({ id, email, name: `Test ${role}`, role, password_hash: 'fixture only' });
  cleanup(async () => {
    await db('admin_audit_events').where({actor_id:id}).delete();
    await db('admin_issues').where({reporter_id:id}).orWhere({assigned_to:id}).delete();
    await db('users').where({ id }).delete();
  });
  await db('sessions').insert({ token_hash: tokenHash, user_id: id, expires_at: new Date(Date.now() + 300_000) });
  return { id, email, token };
}
