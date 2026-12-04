const { readFileSync } = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { isAllowedUniversityEmail, isValidRegistrationPassword } = require('../validation/authValidation');
const { hashPassword, verifyPassword } = require('../services/passwordService');

class OperatorError extends Error {}

async function ensureSchema(client) {
  const { rows } = await client.query(`
    SELECT to_regclass('public.administrator_credentials') IS NOT NULL
      AND EXISTS (
        SELECT FROM pg_catalog.pg_attribute
        WHERE attrelid = to_regclass('public.auth_sessions')
          AND attname = 'session_role' AND NOT attisdropped
      ) AS ready`);
  if (!rows[0].ready) {
    const file = path.join(__dirname, '../../database/migrations/014_administrator_passwords.sql');
    await client.query(readFileSync(file, 'utf8'));
  }
}

async function changeAdministrator(client, action, rawEmail, administratorPassword) {
  if (action !== 'grant' && action !== 'revoke') throw new OperatorError('Choose grant or revoke.');
  if (!isAllowedUniversityEmail(rawEmail)) {
    throw new OperatorError('Enter a valid @student.ysu.edu or @ysu.edu email address.');
  }
  const granting = action === 'grant';
  if (granting && !isValidRegistrationPassword(administratorPassword)) {
    throw new OperatorError('Use 15 to 128 characters for the administrator password.');
  }
  const email = rawEmail.trim().toLowerCase();
  const role = granting ? 'moderator' : 'member';
  const accountMissing = granting
    ? 'Could not find one active, verified Penguin Search account with this YSU email.'
    : 'Could not find one Penguin Search account with this YSU email.';

  await client.query('BEGIN');
  try {
    // Sign-in takes these account and credential locks in the same order.
    const { rows: accounts } = await client.query(
      `SELECT u.id, u.app_role FROM public.app_users u
       JOIN public.user_credentials c ON c.user_id = u.id
       WHERE c.email = $1 AND (NOT $2::boolean OR u.account_status = 'active')
       FOR UPDATE OF u`, [email, granting],
    );
    if (accounts.length !== 1) throw new OperatorError(accountMissing);
    const { id, app_role: previousRole } = accounts[0];
    const { rows: credentials } = await client.query(
      `SELECT c.password_hash AS member_hash, a.password_hash AS admin_hash
       FROM public.user_credentials c
       LEFT JOIN public.administrator_credentials a ON a.user_id = c.user_id
       WHERE c.user_id = $1 AND c.email = $2 AND (NOT $3::boolean OR c.verified_at IS NOT NULL)
       FOR UPDATE OF c`, [id, email, granting],
    );
    if (credentials.length !== 1) throw new OperatorError(accountMissing);
    const { member_hash: memberHash, admin_hash: adminHash } = credentials[0];
    let credentialChanged = false;
    if (granting) {
      if (await verifyPassword(administratorPassword, memberHash)) {
        throw new OperatorError('Choose an administrator password different from your regular Penguin Search password.');
      }
      if (!adminHash || !(await verifyPassword(administratorPassword, adminHash))) {
        const newHash = await hashPassword(administratorPassword);
        await client.query(
          `INSERT INTO public.administrator_credentials (user_id, password_hash) VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
          [id, newHash],
        );
        credentialChanged = true;
      }
    } else if (adminHash) {
      await client.query('DELETE FROM public.administrator_credentials WHERE user_id = $1', [id]);
      credentialChanged = true;
    }
    const changed = previousRole !== role || credentialChanged;
    if (previousRole !== role) {
      await client.query('UPDATE public.app_users SET app_role = $1 WHERE id = $2', [role, id]);
    }
    if (changed) {
      await client.query("DELETE FROM public.auth_sessions WHERE user_id = $1 AND session_role = 'moderator'", [id]);
    }
    await client.query('COMMIT');
    return { changed, role };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  // All passwords arrive on standard input so they stay out of command history and arguments.
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const { action, email, password, administratorPassword } = JSON.parse(input);
  if (!['grant', 'revoke', 'migrate'].includes(action)) throw new OperatorError('Choose grant, revoke, or migrate.');
  if (typeof password !== 'string' || !password) throw new OperatorError('Enter the PostgreSQL postgres password.');
  if (action === 'grant' && administratorPassword === password) {
    throw new OperatorError('Choose an administrator password different from the PostgreSQL password.');
  }
  const client = new Client({
    database: process.env.PGDATABASE || 'penguin_search_setup_check',
    user: 'postgres', password, connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    await ensureSchema(client);
    if (action === 'migrate') {
      console.log('Database is ready for separate member and administrator passwords.');
      return;
    }
    await changeAdministrator(client, action, email, administratorPassword);
    console.log(action === 'grant'
      ? 'Administrator password is ready. Use your regular password for Home and your administrator password for the dashboard.'
      : 'Administrator access is off. Your regular Penguin Search password still opens Home.');
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch(error => {
    const message = error instanceof OperatorError ? error.message
      : error.code === '28P01' ? 'PostgreSQL rejected the postgres password.'
      : 'Could not update administrator access. Check your database connection and installed migrations, then try again.';
    console.error(message);
    process.exitCode = 1;
  });
}

module.exports = { changeAdministrator, ensureSchema };
