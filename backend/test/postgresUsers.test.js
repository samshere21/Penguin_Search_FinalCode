const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  createPostgresUserRepository,
  mapUser,
} = require('../repositories/postgresUserRepository');

const { createAuthService } = require('../services/authService');

const ID = '11111111-1111-4111-8111-111111111111';
const HASH = 'test-only-password-hash';

const row = {
  id: ID,
  email: 'test@student.ysu.edu',
  display_name: 'Test Student',
  password_hash: HASH,
  app_role: 'member',
  account_status: 'active',
  verified_at: null,
  created_at: new Date('2026-11-30T15:00:00.000Z'),
};

test('Account mapping preserves internal fields and derives email verification status', () => {
  assert.deepEqual(mapUser(row), {
    id: ID,
    email: row.email,
    displayName: 'Test Student',
    passwordHash: HASH,
    appRole: 'member',
    accountStatus: 'active',
    emailVerified: false,
    verifiedAt: null,
    createdAt: '2026-11-30T15:00:00.000Z',
  });

  const verified = mapUser({
    ...row,
    verified_at: new Date('2026-11-30T15:05:00.000Z'),
  });

  assert.equal(verified.emailVerified, true);
  assert.equal(verified.verifiedAt, '2026-11-30T15:05:00.000Z');
});

test('Email lookup normalizes input and returns null when no account exists', async () => {
  let rows = [row];

  const repository = createPostgresUserRepository({
    async query(sql, values) {
      assert.deepEqual(values, ['test@student.ysu.edu']);
      return { rows };
    },
  });

  assert.deepEqual(
    await repository.findByEmail(' TEST@STUDENT.YSU.EDU '),
    mapUser(row),
  );

  rows = [];

  assert.equal(await repository.findByEmail(row.email), null);
});

test('Invalid account lookup inputs never reach the database', async () => {
  const repository = createPostgresUserRepository({
    query() {
      assert.fail('Unexpected query.');
    },
  });

  for (const id of [null, undefined, 42, {}, 'user-1', ID + '\n']) {
    assert.equal(await repository.findById(id), null);
  }

  for (const email of [null, undefined, 42, {}, '', '   ']) {
    assert.equal(await repository.findByEmail(email), null);
  }
});

test('UUID lookup passes the ID as a parameter and maps the matching account', async () => {
  const repository = createPostgresUserRepository({
    async query(sql, values) {
      assert.deepEqual(values, [ID]);
      return { rows: [row] };
    },
  });

  assert.deepEqual(await repository.findById(ID), mapUser(row));
});

test('Account creation uses server identity and parameterized input', async () => {
  const displayName = "Sam'); DROP TABLE app_users; --";

  const repository = createPostgresUserRepository(
    {
      async query(sql, values) {
        assert.equal(sql.includes(displayName), false);

        assert.deepEqual(values, [
          'local:test-subject',
          displayName,
          row.email,
          HASH,
        ]);

        return {
          rows: [{ ...row, display_name: displayName }],
        };
      },
    },
    { createSubject: () => 'local:test-subject' },
  );

  const result = await repository.createUserIfAbsent({
    email: ' TEST@STUDENT.YSU.EDU ',
    displayName,
    passwordHash: HASH,
    id: 'client-id',
    appRole: 'moderator',
    emailVerified: true,
    authSubject: 'client-subject',
  });

  assert.deepEqual(
    result,
    mapUser({ ...row, display_name: displayName }),
  );

  assert.equal(result.emailVerified, false);
  assert.equal(result.appRole, 'member');
});

test('Existing email and the email uniqueness race both return null', async () => {
  const existing = createPostgresUserRepository({
    async query() {
      return { rows: [] };
    },
  });

  const collision = Object.assign(new Error('Duplicate email'), {
    code: '23505',
    constraint: 'user_credentials_email_key',
  });

  const racing = createPostgresUserRepository({
    async query() {
      throw collision;
    },
  });

  const input = {
    email: row.email,
    displayName: 'Test',
    passwordHash: HASH,
  };

  assert.equal(await existing.createUserIfAbsent(input), null);
  assert.equal(await racing.createUserIfAbsent(input), null);
});

test('Other identity collisions and database failures propagate', async () => {
  for (const failure of [
    new Error('Connection failed'),
    Object.assign(new Error('Subject collision'), {
      code: '23505',
      constraint: 'app_users_auth_subject_key',
    }),
  ]) {
    const repository = createPostgresUserRepository({
      async query() {
        throw failure;
      },
    });

    const operations = [
      () => repository.findByEmail(row.email),
      () => repository.findById(ID),
      () => repository.createUserIfAbsent({
        email: row.email,
        displayName: 'Test',
        passwordHash: HASH,
      }),
      () => repository.completeEmailVerification(ID, HASH),
    ];

    for (const operation of operations) {
      await assert.rejects(
        operation(),
        error => error === failure,
      );
    }
  }
});

test('Verification reports success only when the database updates an eligible account', async () => {
  let rows = [{ user_id: ID }];

  const repository = createPostgresUserRepository({
    async query(sql, values) {
      assert.deepEqual(values, [ID, HASH]);
      return { rows };
    },
  });

  assert.equal(
    await repository.completeEmailVerification(ID, HASH),
    true,
  );

  rows = [];

  assert.equal(
    await repository.completeEmailVerification(ID, HASH),
    false,
  );
});

test('Invalid verification inputs are rejected before querying', async () => {
  const repository = createPostgresUserRepository({
    query() {
      assert.fail('Unexpected query.');
    },
  });

  assert.equal(
    await repository.completeEmailVerification('user-1', HASH),
    false,
  );

  for (const hash of [null, undefined, '', 42]) {
    await assert.rejects(
      repository.completeEmailVerification(ID, hash),
      TypeError,
    );
  }
});

test('Registration works with the PostgreSQL adapter without returning account secrets', async () => {
  const password = 'Penguin database test password!';

  const repository = createPostgresUserRepository(
    {
      async query(sql, values) {
        assert.deepEqual(values, [
          'local:test-subject',
          'Test Student',
          row.email,
          HASH,
        ]);

        assert.equal(values.includes(password), false);

        return { rows: [row] };
      },
    },
    { createSubject: () => 'local:test-subject' },
  );

  const service = createAuthService(repository, {
    hashPasswordFn: async value => {
      assert.equal(value, password);
      return HASH;
    },
  });

  const result = await service.register({
    displayName: 'Test Student',
    email: row.email,
    password,
  });

  assert.deepEqual(result, {
    ok: true,
    status: 202,
    message: 'Registration request received.',
  });
});