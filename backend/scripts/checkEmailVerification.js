const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');

const {
  createPostgresUserRepository,
} = require('../repositories/postgresUserRepository');

const {
  createPostgresVerificationService,
} = require('../services/postgresVerificationService');

const {
  createEmailVerificationService,
} = require('../services/emailVerificationService');

const {
  hashPassword,
  verifyPassword,
} = require('../services/passwordService');

async function runCheck(pool) {
  const client = await pool.connect();
  let active = false;

  try {
    const identity = await client.query(
      'SELECT current_database() AS database, current_user AS role',
    );

    assert.equal(
      identity.rows[0].database,
      'penguin_search_setup_check',
    );

    assert.equal(identity.rows[0].role, 'penguin_app');

    await client.query('BEGIN');
    active = true;

    // Test-only adapter:
    // Service transactions become savepoints inside the outer transaction.
    // The final rollback removes all temporary test data.
    // Run operations sequentially; do not use this adapter in the application.
    const testPool = {
      async connect() {
        return {
          async query(sql, values) {
            if (sql === 'BEGIN') {
              return client.query('SAVEPOINT verification_check');
            }

            if (sql === 'COMMIT') {
              return client.query(
                'RELEASE SAVEPOINT verification_check',
              );
            }

            if (sql === 'ROLLBACK') {
              await client.query(
                'ROLLBACK TO SAVEPOINT verification_check',
              );

              return client.query(
                'RELEASE SAVEPOINT verification_check',
              );
            }

            return client.query(sql, values);
          },

          release() {},
        };
      },
    };

    const users = createPostgresUserRepository(client);
    const tokens = createPostgresVerificationService(testPool);

    const originalHash = await hashPassword(
      'Temporary original password 123!',
    );

    const finalPassword = 'Temporary final password 456!';

    const details = {
      email: `check-${randomUUID()}@ysu.edu`,
      displayName: 'Temporary Verification Check',
      passwordHash: originalHash,
    };

    const user = await users.createUserIfAbsent(details);

    assert.ok(user);
    assert.equal(user.emailVerified, false);
    assert.equal(await users.createUserIfAbsent(details), null);

    assert.equal(
      (await users.findById(user.id)).passwordHash,
      originalHash,
    );

    console.log('PASS: account creation and duplicate protection');

    const first = await tokens.issue(user.id);
    const second = await tokens.issue(user.id);

    assert.ok(first && second);
    assert.notEqual(first.token, second.token);

    assert.equal(
      await tokens.complete(first.token, originalHash),
      false,
    );

    const stored = await client.query(
      `SELECT token_hash FROM public.email_verification_tokens
       WHERE user_id = $1::uuid`,
      [user.id],
    );

    assert.equal(stored.rows.length, 1);

    assert.equal(
      stored.rows[0].token_hash,
      createHash('sha256').update(second.token).digest('hex'),
    );

    console.log(
      'PASS: only a digest is stored; replacement invalidates the old link',
    );

    // Deliberately violate migration 009's hash constraint.
    // The failed update must also roll back token deletion.
    await assert.rejects(
      tokens.complete(second.token, 'invalid hash'),
      error =>
        error.code === '23514' &&
        error.constraint === 'user_credentials_hash_check',
    );

    const unchanged = await users.findById(user.id);

    assert.equal(unchanged.emailVerified, false);
    assert.equal(unchanged.passwordHash, originalHash);

    const retainedToken = await client.query(
      `SELECT user_id FROM public.email_verification_tokens
       WHERE user_id = $1::uuid`,
      [user.id],
    );

    assert.equal(retainedToken.rows.length, 1);

    console.log(
      'PASS: failed credential update preserves both account and token',
    );

    // A fresh service instance reads the existing token from PostgreSQL.
    const freshTokens = createPostgresVerificationService(testPool);

    const verification = createEmailVerificationService(
      users,
      freshTokens,
    );

    assert.deepEqual(
      await verification.verifyEmail(second.token, finalPassword),
      {
        ok: true,
        status: 200,
        message: 'Email verified.',
      },
    );

    const verified = await users.findById(user.id);

    assert.equal(verified.emailVerified, true);
    assert.ok(verified.verifiedAt);

    assert.equal(
      await verifyPassword(finalPassword, verified.passwordHash),
      true,
    );

    assert.equal(
      await verifyPassword(
        'Temporary original password 123!',
        verified.passwordHash,
      ),
      false,
    );

    assert.equal(
      await freshTokens.complete(second.token, originalHash),
      false,
    );

    assert.equal(await freshTokens.issue(user.id), null);

    console.log(
      'PASS: verification saves the final password and prevents token reuse',
    );

    const expiringUser = await users.createUserIfAbsent({
      ...details,
      email: `check-${randomUUID()}@ysu.edu`,
    });

    const expired = await tokens.issue(expiringUser.id);

    await client.query(
      `UPDATE public.email_verification_tokens
       SET created_at = clock_timestamp() - interval '2 hours',
           expires_at = clock_timestamp() - interval '1 hour'
       WHERE user_id = $1::uuid`,
      [expiringUser.id],
    );

    assert.equal(
      await tokens.complete(expired.token, originalHash),
      false,
    );

    assert.equal(
      (await users.findById(expiringUser.id)).emailVerified,
      false,
    );

    console.log('PASS: expired links cannot verify accounts');

    await client.query('ROLLBACK');
    active = false;

    const remaining = await client.query(
      'SELECT id FROM public.app_users WHERE id = ANY($1::uuid[])',
      [[user.id, expiringUser.id]],
    );

    assert.equal(remaining.rows.length, 0);

    console.log('PASS: all temporary test accounts rolled back');
    console.log('ALL DATABASE VERIFICATION CHECKS PASSED');
  } finally {
    try {
      if (active) {
        await client.query('ROLLBACK');
      }
    } finally {
      client.release();
    }
  }
}

async function main() {
  const pool = require('../db');

  try {
    await runCheck(pool);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(
      'CHECK FAILED:',
      error.code || error.name,
      error.message,
    );

    process.exitCode = 1;
  });
}

module.exports = { runCheck };