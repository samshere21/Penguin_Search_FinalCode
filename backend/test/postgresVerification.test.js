const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const {
  createPostgresVerificationService,
} = require('../services/postgresVerificationService');

const {
  createEmailVerificationService,
} = require('../services/emailVerificationService');

const {
  createVerificationTokenService,
} = require('../services/verificationTokenService');

const ID = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'a'.repeat(64);
const DIGEST = createHash('sha256').update(TOKEN).digest('hex');
const HASH = 'test-password-hash';
const PASSWORD = 'A long test password!';

const account = () => [
  {
    match: /SELECT id FROM public.app_users/,
    rows: [{ id: ID }],
  },
  {
    match: /SELECT user_id FROM public.user_credentials/,
    rows: [{ user_id: ID }],
  },
];

const lookup = () => ({
  match: /SELECT user_id FROM public.email_verification_tokens/,
  rows: [{ user_id: ID }],
  values: [DIGEST],
});

function fakePool(steps, { rollbackFails = false } = {}) {
  const calls = [];
  let released = false;
  let discarded;

  return {
    calls,

    async connect() {
      return {
        async query(sql, values) {
          calls.push({ sql, values });

          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) {
            if (sql === 'ROLLBACK' && rollbackFails) {
              throw new Error('Rollback failed');
            }

            return { rows: [] };
          }

          const step = steps.shift();

          assert.ok(step, 'Unexpected SQL query');
          assert.match(sql, step.match);

          if (step.values) {
            assert.deepEqual(values, step.values);
          }

          if (step.error) throw step.error;

          return { rows: step.rows || [] };
        },

        release(error) {
          released = true;
          discarded = error;
        },
      };
    },

    check(ending = 'COMMIT', shouldDiscard = false) {
      assert.equal(steps.length, 0);
      assert.equal(calls[0].sql, 'BEGIN');
      assert.equal(calls.at(-1).sql, ending);
      assert.equal(released, true);
      assert.equal(Boolean(discarded), shouldDiscard);

      if (ending === 'ROLLBACK') {
        assert.equal(
          calls.some(call => call.sql === 'COMMIT'),
          false,
        );
      }
    },
  };
}

test('Invalid verification inputs never open a database connection', async () => {
  const service = createPostgresVerificationService({
    connect() {
      assert.fail('Unexpected connection');
    },
  });

  for (const id of [null, '', 'user-1', ID + '\n']) {
    await assert.rejects(service.issue(id), TypeError);
  }

  for (const token of [
    null,
    '',
    'a'.repeat(63),
    'G'.repeat(64),
  ]) {
    assert.equal(await service.complete(token, HASH), false);
  }

  await assert.rejects(service.complete(TOKEN, ''), TypeError);
});

test('Issuing a link stores its digest and returns its expiry after commit', async () => {
  const pool = fakePool([
    ...account(),
    {
      match: /INSERT INTO public.email_verification_tokens/,
      rows: [{
        expires_at: new Date('2026-12-01T18:30:00Z'),
      }],
    },
  ]);

  const result = await createPostgresVerificationService(pool)
    .issue(ID);

  assert.match(result.token, /^[0-9a-f]{64}$/);
  assert.equal(result.expiresAt, '2026-12-01T18:30:00.000Z');

  const insert = pool.calls.find(
    call => call.sql.includes('INSERT INTO'),
  );

  assert.deepEqual(insert.values, [
    ID,
    createHash('sha256').update(result.token).digest('hex'),
  ]);

  assert.equal(insert.values.includes(result.token), false);

  pool.check();
});

test('An ineligible account receives no verification link', async () => {
  for (const steps of [
    [
      {
        match: /SELECT id FROM public.app_users/,
        rows: [],
      },
    ],
    [
      account()[0],
      {
        match: /SELECT user_id FROM public.user_credentials/,
        rows: [],
      },
    ],
  ]) {
    const pool = fakePool(steps);

    assert.equal(
      await createPostgresVerificationService(pool).issue(ID),
      null,
    );

    pool.check();
  }
});

test('Verification consumes the token and updates credentials in one transaction', async () => {
  const pool = fakePool([
    lookup(),
    ...account(),
    {
      match: /DELETE FROM public.email_verification_tokens/,
      rows: [{ user_id: ID }],
      values: [ID, DIGEST],
    },
    {
      match: /UPDATE public.user_credentials/,
      rows: [{ user_id: ID }],
      values: [ID, HASH],
    },
  ]);

  assert.equal(
    await createPostgresVerificationService(pool)
      .complete(TOKEN, HASH),
    true,
  );

  pool.check();
});

test('An unknown or expired token causes no account update', async () => {
  const pool = fakePool([
    { ...lookup(), rows: [] },
  ]);

  assert.equal(
    await createPostgresVerificationService(pool)
      .complete(TOKEN, HASH),
    false,
  );

  pool.check();
});

test('Verification stops when the account is ineligible', async () => {
  const pool = fakePool([
    lookup(),
    account()[0],
    {
      match: /SELECT user_id FROM public.user_credentials/,
      rows: [],
    },
  ]);

  assert.equal(
    await createPostgresVerificationService(pool)
      .complete(TOKEN, HASH),
    false,
  );

  pool.check();
});

test('A token replaced or expired while waiting for locks cannot verify', async () => {
  const pool = fakePool([
    lookup(),
    ...account(),
    {
      match: /DELETE FROM public.email_verification_tokens/,
      rows: [],
    },
  ]);

  assert.equal(
    await createPostgresVerificationService(pool)
      .complete(TOKEN, HASH),
    false,
  );

  pool.check();
});

test('A failed credential update rolls back instead of reporting success', async () => {
  const failure = new Error('Update failed');

  const pool = fakePool([
    lookup(),
    ...account(),
    {
      match: /DELETE FROM public.email_verification_tokens/,
      rows: [{ user_id: ID }],
    },
    {
      match: /UPDATE public.user_credentials/,
      error: failure,
    },
  ]);

  await assert.rejects(
    createPostgresVerificationService(pool)
      .complete(TOKEN, HASH),
    error => error === failure,
  );

  pool.check('ROLLBACK');
});

test('Rollback failures discard the connection and preserve the original error', async () => {
  const failure = new Error('Query failed');

  const pool = fakePool(
    [{ ...lookup(), error: failure }],
    { rollbackFails: true },
  );

  await assert.rejects(
    createPostgresVerificationService(pool)
      .complete(TOKEN, HASH),
    error => error === failure,
  );

  pool.check('ROLLBACK', true);
});

test('A hashing failure does not consume a database verification token', async () => {
  const failure = new Error('Hashing failed');

  const service = createEmailVerificationService(
    null,
    {
      complete() {
        assert.fail('Token must not be consumed');
      },
    },
    {
      hashPasswordFn: async () => {
        throw failure;
      },
    },
  );

  await assert.rejects(
    service.verifyEmail(TOKEN, PASSWORD),
    error => error === failure,
  );
});

test('The email service uses atomic completion and returns generic results', async () => {
  let succeeds = true;

  const service = createEmailVerificationService(
    null,
    {
      async complete(token, hash) {
        assert.equal(token, TOKEN);
        assert.equal(hash, HASH);
        return succeeds;
      },
    },
    {
      hashPasswordFn: async password => {
        assert.equal(password, PASSWORD);
        return HASH;
      },
    },
  );

  assert.deepEqual(
    await service.verifyEmail(TOKEN, PASSWORD),
    {
      ok: true,
      status: 200,
      message: 'Email verified.',
    },
  );

  succeeds = false;

  assert.equal(
    (await service.verifyEmail(TOKEN, PASSWORD)).error.code,
    'INVALID_VERIFICATION',
  );

  assert.equal(
    (await service.verifyEmail('bad', PASSWORD)).error.code,
    'INVALID_VERIFICATION',
  );

  assert.equal(
    (await service.verifyEmail(TOKEN, 'short')).error.code,
    'INVALID_PASSWORD',
  );
});

test('The isolated memory factory still replaces, consumes, and expires tokens', () => {
  let now = 1000;

  const service = createVerificationTokenService({
    now: () => now,
  });

  const first = service.issue('test-user');
  const second = service.issue('test-user');

  assert.equal(service.consume(first.token), null);
  assert.equal(service.consume(second.token), 'test-user');
  assert.equal(service.consume(second.token), null);

  const third = service.issue('test-user');

  now += 30 * 60 * 1000;

  assert.equal(service.consume(third.token), null);
});