import { roles } from '@grocery/shared';
import { connectDatabase } from '../api/dist/database.js';
import { readConfig } from '../api/dist/config.js';
import { createUser } from '../api/dist/identity/identity.js';

const [role, email, name] = process.argv.slice(2);
if (!roles.includes(role) || !email || !name || !process.env.PROVISION_PASSWORD) {
  throw new Error('Provide a role, email and name as arguments and set PROVISION_PASSWORD in the process environment.');
}

const db = connectDatabase(readConfig().databaseUrl);
try {
  const user = await createUser(db, { email, name, password: process.env.PROVISION_PASSWORD }, role);
  console.log(JSON.stringify({ id: user.id, role: user.role }));
} catch (error) {
  console.error(error instanceof Error && 'code' in error ? error.code : 'Account provisioning failed.');
  process.exitCode = 1;
} finally {
  await db.destroy();
}
