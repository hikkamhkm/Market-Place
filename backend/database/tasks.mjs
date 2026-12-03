import { fileURLToPath } from 'node:url';
import { connectDatabase } from '../api/dist/database.js';
import { readConfig } from '../api/dist/config.js';

export const migrations = {
  directory: fileURLToPath(new URL('./migrations', import.meta.url)),
  loadExtensions: ['.cjs'],
  // MySQL DDL implicitly commits. Each migration must define its own recovery.
  disableTransactions: true,
};

export const seeds = {
  directory: fileURLToPath(new URL('./seeds', import.meta.url)),
  loadExtensions: ['.cjs'],
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const action = process.argv[2];
  if (action !== 'migrate' && action !== 'seed') throw new Error('Expected migrate or seed.');
  const migrationUrl = action === 'migrate' ? process.env.MIGRATION_DATABASE_URL : undefined;
  const configuration = readConfig(migrationUrl ? { ...process.env, DATABASE_URL: migrationUrl } : process.env);
  if (action === 'seed' && configuration.production) throw new Error('Demo seeding is disabled in production.');
  const db = connectDatabase(configuration.databaseUrl);
  try {
    if (action === 'migrate') {
      const [batch, applied] = await db.migrate.latest(migrations);
      console.log(JSON.stringify({ batch, applied }));
    } else {
      if (!process.env.DEMO_PASSWORD || process.env.DEMO_PASSWORD.length < 12) {
        throw new Error('Set a DEMO_PASSWORD of at least 12 characters in the development shell.');
      }
      await db.seed.run(seeds);
      console.log('Demo seed complete.');
    }
  } finally {
    await db.destroy();
  }
}
