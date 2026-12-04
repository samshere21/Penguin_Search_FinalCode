'use strict';

const { randomBytes, randomUUID } = require('node:crypto');
const db = require('../db');
const { createPostgresUserRepository } = require('../repositories/postgresUserRepository');
const { createPostgresVerificationService } = require('../services/postgresVerificationService');
const { createEmailVerificationService } = require('../services/emailVerificationService');
const { hashPassword } = require('../services/passwordService');

// The verification service owns its transactions. Use savepoints so creating
// and verifying this fixture can both roll back if either step fails.
function verificationPool(client) {
  return {
    async connect() {
      return {
        query(sql, values) {
          if (sql === 'BEGIN') return client.query('SAVEPOINT test_verification');
          if (sql === 'COMMIT') return client.query('RELEASE SAVEPOINT test_verification');
          if (sql === 'ROLLBACK') return client.query('ROLLBACK TO SAVEPOINT test_verification');
          return client.query(sql, values);
        },
        release() {},
      };
    },
  };
}

async function createLocalTestAccount(pool) {
  const client = await pool.connect();
  let inTransaction = false;
  try {
    if (!['localhost', '127.0.0.1', '::1'].includes(client.host)) {
      throw new Error('Use the PostgreSQL instance on this computer.');
    }
    const { rows } = await client.query('SELECT current_database() AS db, current_user AS role');
    if (rows[0].db !== 'penguin_search_setup_check' || rows[0].role !== 'penguin_app') {
      throw new Error('Use penguin_app in the local penguin_search_setup_check database.');
    }

    const email = `demo-${randomUUID()}@student.ysu.edu`;
    const password = randomBytes(18).toString('base64url');
    const users = createPostgresUserRepository(client);
    const tokens = createPostgresVerificationService(verificationPool(client));
    const verification = createEmailVerificationService(users, tokens);
    const initialHash = await hashPassword(randomBytes(32).toString('base64url'));

    await client.query('BEGIN');
    inTransaction = true;
    const user = await users.createUserIfAbsent({
      email, displayName: 'Local Test Student', passwordHash: initialHash,
    });
    if (!user) throw new Error('The generated address already exists. Run the script again.');

    // Only this newly created synthetic member can receive the local test token.
    const issued = await tokens.issue(user.id);
    if (!issued || !(await verification.verifyEmail(issued.token, password)).ok) {
      throw new Error('Could not complete verification for the new test account.');
    }
    await client.query('COMMIT');
    inTransaction = false;
    return { email, password };
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function main() {
  try {
    const { email, password } = await createLocalTestAccount(db);
    console.log('Local test account ready. Enter these in the Penguin Search sign-in form.');
    console.log('YSU email:', email);
    console.log('Penguin Search password:', password);
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('Could not create the local test account:', error.code || error.message);
    process.exitCode = 1;
  });
}

module.exports = { createLocalTestAccount };