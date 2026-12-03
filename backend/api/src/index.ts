import { createApp } from './app.js';
import { readConfig } from './config.js';
import { connectDatabase } from './database.js';

const config = readConfig();
const database = connectDatabase(config.databaseUrl);
const app = createApp(database, {
  secureCookies: config.production,
  browserOrigin: config.browserOrigin,
  trustProxyHops: config.trustProxyHops,
});
const server = app.listen(config.port, config.host, () => {
  console.info(JSON.stringify({ event: 'api_listening', host: config.host, port: config.port }));
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => { void database.destroy(); });
  });
}
