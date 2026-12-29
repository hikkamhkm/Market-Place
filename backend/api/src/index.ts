import express from 'express';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { connectDatabase } from './database.js';
import { startAlerts } from './admin/alerts.js';

const config = readConfig();
const database = connectDatabase(config.databaseUrl);
const app = createApp(database, {
  secureCookies: config.production,
  browserOrigin: config.browserOrigin,
  trustProxyHops: config.trustProxyHops,
});
const stopAlerts=startAlerts(database);
const server = app.listen(config.port, config.host, () => {
  console.info(JSON.stringify({ event: 'api_listening', host: config.host, port: config.port }));
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;

const webServers = process.env.SERVE_MOBILE_WEB === 'true'
  ? ['customer', 'rider'].map((name, index) => {
    const root = fileURLToPath(new URL(`../../../apps/${name}-mobile/dist/`, import.meta.url));
    return express().disable('x-powered-by').use(express.static(root)).use(app).listen(8081 + index, config.host);
  }) : [];

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopAlerts();
    for (const web of webServers) web.close();
    server.close(() => { void database.destroy(); });
  });
}
