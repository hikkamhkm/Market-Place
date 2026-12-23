import { connectDatabase } from '../api/dist/database.js';
import { readConfig } from '../api/dist/config.js';
import { resetPassword } from '../api/dist/identity/identity.js';

const [email] = process.argv.slice(2);
const password = process.env.RESET_PASSWORD;
if (process.argv.length !== 3 || !email || !password) {
  console.error('Provide one account email and set RESET_PASSWORD in the operator shell.');
  process.exitCode = 1;
} else {
  const db = connectDatabase(readConfig().databaseUrl);
  try {
    await resetPassword(db, { email, password });
    console.log('Password updated. Existing sessions were revoked.');
  } catch (error) {
    if (error?.code === 'ACCOUNT_NOT_FOUND') console.error('No active account uses that email.');
    else if (error?.name === 'ZodError') console.error('Use a valid email and a password of 12 to 128 characters.');
    else console.error('Password reset failed.');
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}
