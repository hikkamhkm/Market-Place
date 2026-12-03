import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createApp } from '../dist/app.js';
import { readConfig } from '../dist/config.js';
import { connectDatabase } from '../dist/database.js';

test('configuration rejects invalid fields without including supplied values', () => {
  assert.throws(() => readConfig({ DATABASE_URL: 'bad-secret', PORT: 'x' }), (error) =>
    /PORT/.test(error.message) && /DATABASE_URL/.test(error.message) && !/bad-secret/.test(error.message));
});

test('valid MySQL configuration can construct the connection pool', async () => {
  const databaseUrl = 'mysql://example:example@127.0.0.1:3306/grocery';
  const config = readConfig({ DATABASE_URL: databaseUrl });
  const db = connectDatabase(config.databaseUrl);
  assert.equal(db.client.config.client, 'mysql2');
  await db.destroy();
});

test('production requires a canonical HTTPS dashboard origin', () => {
  const env = { NODE_ENV: 'production', DATABASE_URL: 'mysql://example:example@127.0.0.1/grocery' };
  assert.throws(() => readConfig(env), /HTTPS APP_ORIGIN/);
  assert.throws(() => readConfig({ ...env, APP_ORIGIN: 'http://example.test' }), /HTTPS APP_ORIGIN/);
  assert.equal(readConfig({ ...env, APP_ORIGIN: 'https://example.test/' }).browserOrigin, 'https://example.test');
});

test('HTTP health and error contracts expose a request ID and report database failure', async (t) => {
  const db = { raw: () => ({ timeout: () => Promise.reject(new Error('private detail')) }) };
  const server = createApp(db).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  assert.deepEqual(await (await fetch(`${base}/health/live`)).json(), { status: 'ok' });
  const ready = await fetch(`${base}/health/ready`);
  assert.equal(ready.status, 503);
  const body = await ready.json();
  assert.equal(body.error.code, 'DATABASE_UNAVAILABLE');
  assert.equal(body.error.requestId, ready.headers.get('X-Request-Id'));
  assert.equal((await fetch(`${base}/missing`)).status, 404);
});
