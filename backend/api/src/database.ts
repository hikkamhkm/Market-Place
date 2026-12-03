import knex from 'knex';
import type { Connection } from 'mysql2';

export function connectDatabase(databaseUrl: string) {
  const environmentUrl = new URL(databaseUrl);
  return knex({
    client: 'mysql2',
    connection: {
      host: environmentUrl.hostname,
      port: Number(environmentUrl.port || 3306),
      user: decodeURIComponent(environmentUrl.username),
      password: decodeURIComponent(environmentUrl.password),
      database: decodeURIComponent(environmentUrl.pathname.slice(1)),
      charset: 'utf8mb4',
      timezone: 'Z',
      connectTimeout: 5000,
      supportBigNumbers: true,
      bigNumberStrings: true,
      ...(environmentUrl.searchParams.get('tls') === 'true' && { ssl: { rejectUnauthorized: true } }),
    },
    pool: {
      min: 0,
      max: 10,
      afterCreate(connection: Connection, done: (error: Error | null, connection: Connection) => void) {
        connection.query("SET SESSION time_zone = '+00:00', SESSION innodb_lock_wait_timeout = 5",
          (error) => done(error, connection));
      },
    },
    acquireConnectionTimeout: 5000,
  });
}
