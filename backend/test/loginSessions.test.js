const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const {
  createLoginService,
} = require('../services/loginService');

const {
  createPostgresSessionRepository,
} = require('../repositories/postgresSessionRepository');

const ID = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'a'.repeat(64);
const DIGEST = createHash('sha256').update(TOKEN).digest('hex');
const HASH = 'test-only-password-hash';
const PASSWORD = ' A long test password! ';
const EXPIRY = '2026-12-02T12:00:00.000Z';

const USER = {
  id: ID,
  email: 'test@student.ysu.edu',
  displayName: 'Test Student',
  appRole: 'member',
  accountStatus: 'active',
  emailVerified: true,
  passwordHash: HASH,
};

const PUBLIC_USER = {
  id: ID,
  email: USER.email,
  displayName: USER.displayName,
  appRole: 'member',
};

function fixture({
  user = USER,
  matches = true,
  stored = true,
} = {}) {
  const calls = [];

  const users = {
    async findByEmail(email) {
      calls.push(['find', email]);
      return user;
    },
  };

  const sessions = {
    async createForUser(details) {
      calls.push(['create', details]);
      return stored
        ? { user: USER, expiresAt: EXPIRY }
        : null;
    },

    async findByTokenHash(hash) {
      calls.push(['lookup', hash]);
      return null;
    },

    async revoke(hash) {
      calls.push(['revoke', hash]);
    },
  };

  const options = {
    async verifyPasswordFn(password, hash) {
      calls.push(['verify', password, hash]);
      return matches;
    },

    createToken: () => TOKEN,
  };

  return {
    calls,
    users,
    sessions,
    options,
    service: createLoginService(users, sessions, options),
  };
}

test('Login normalizes email, preserves password spaces, and stores only a token digest', async () => {
  const f = fixture();

  const result = await f.service.login({
    email: ' TEST@STUDENT.YSU.EDU ',
    password: PASSWORD,
    userId: 'attacker',
    appRole: 'moderator',
    emailVerified: true,
  });

  assert.deepEqual(result, {
    ok: true,
    status: 200,
    sessionToken: TOKEN,
    expiresAt: EXPIRY,
    user: PUBLIC_USER,
  });

  assert.match(f.calls[2][2], /^scrypt\$131072\$8\$1\$/);
  assert.deepEqual(f.calls, [
    ['find', USER.email],
    ['verify', PASSWORD, HASH],
    ['verify', PASSWORD, f.calls[2][2]],
    ['create', {
      userId: ID,
      expectedPasswordHash: HASH,
      sessionRole: 'member',
      tokenHash: DIGEST,
    }],
  ]);
});

test('Unknown email, wrong password, unverified and suspended accounts get the same rejection', async () => {
  let expected;

  for (const settings of [
    { user: null },
    { matches: false },
    { user: { ...USER, emailVerified: false } },
    { user: { ...USER, accountStatus: 'suspended' } },
  ]) {
    const f = fixture(settings);

    const result = await f.service.login({
      email: USER.email,
      password: PASSWORD,
    });

    expected ??= result;

    assert.deepEqual(result, expected);
    assert.equal(result.status, 401);

    assert.equal(
      f.calls.filter(call => call[0] === 'verify').length,
      2,
    );

    assert.equal(
      f.calls.some(call => call[0] === 'create'),
      false,
    );

    if (settings.user === null) {
      assert.match(
        f.calls[1][2],
        /^scrypt\$131072\$8\$1\$/,
      );
    }
  }
});

test('Malformed login input is rejected before database or password work', async () => {
  const f = fixture();

  for (const input of [
    null,
    [],
    'text',
    {},
    { email: 'test@example.com', password: PASSWORD },
    { email: USER.email, password: 42 },
    { email: USER.email, password: '' },
    { email: USER.email, password: 'a'.repeat(129) },
    { email: USER.email, password: '\ud800' },
  ]) {
    assert.equal(
      (await f.service.login(input)).status,
      401,
    );
  }

  assert.deepEqual(f.calls, []);
});

test('A changed password or account eligibility prevents session creation', async () => {
  const f = fixture({ stored: false });

  const result = await f.service.login({
    email: USER.email,
    password: PASSWORD,
  });

  assert.equal(result.status, 401);
  assert.equal(result.sessionToken, undefined);
});

test('Lookup, password verification, and session-storage errors propagate', async () => {
  for (const stage of ['find', 'verify', 'create']) {
    const f = fixture();
    const failure = new Error('Private storage failure');

    const fail = async () => {
      throw failure;
    };

    if (stage === 'find') f.users.findByEmail = fail;
    if (stage === 'verify') f.options.verifyPasswordFn = fail;
    if (stage === 'create') f.sessions.createForUser = fail;

    const service = createLoginService(
      f.users,
      f.sessions,
      f.options,
    );

    await assert.rejects(
      service.login({
        email: USER.email,
        password: PASSWORD,
      }),
      error => error === failure,
    );
  }
});

test('Authentication rejects malformed or absent sessions and returns only public user fields', async () => {
  const f = fixture();

  for (const token of [
    null,
    '',
    'a'.repeat(63),
    'G'.repeat(64),
    TOKEN + '\n',
  ]) {
    assert.equal(
      await f.service.authenticate(token),
      null,
    );
  }

  assert.deepEqual(f.calls, []);
  assert.equal(await f.service.authenticate(TOKEN), null);

  f.sessions.findByTokenHash = async hash => {
    assert.equal(hash, DIGEST);
    return { user: USER, expiresAt: EXPIRY };
  };

  assert.deepEqual(
    await f.service.authenticate(TOKEN),
    {
      user: PUBLIC_USER,
      expiresAt: EXPIRY,
    },
  );
});

test('Logout revokes only its session and repeated logout remains successful', async () => {
  const f = fixture();
  const otherHash = 'b'.repeat(64);
  const records = new Set([DIGEST, otherHash]);

  f.sessions.revoke = async hash => {
    records.delete(hash);
  };

  f.sessions.findByTokenHash = async hash =>
    records.has(hash)
      ? { user: USER, expiresAt: EXPIRY }
      : null;

  assert.ok(await f.service.authenticate(TOKEN));

  assert.deepEqual(
    await f.service.logout(TOKEN),
    { ok: true, status: 204 },
  );

  assert.equal(await f.service.authenticate(TOKEN), null);

  assert.deepEqual(
    await f.service.logout(TOKEN),
    { ok: true, status: 204 },
  );

  assert.deepEqual(
    await f.service.logout('bad'),
    { ok: true, status: 204 },
  );

  assert.deepEqual([...records], [otherHash]);
});

test('Separate logins generate distinct random session tokens', async () => {
  const f = fixture();

  const service = createLoginService(
    f.users,
    f.sessions,
    { verifyPasswordFn: f.options.verifyPasswordFn },
  );

  const first = await service.login({
    email: USER.email,
    password: PASSWORD,
  });

  const second = await service.login({
    email: USER.email,
    password: PASSWORD,
  });

  assert.match(first.sessionToken, /^[0-9a-f]{64}$/);
  assert.match(second.sessionToken, /^[0-9a-f]{64}$/);
  assert.notEqual(first.sessionToken, second.sessionToken);
});

function database(rows, failure) {
  const calls = [];
  let released = false;

  return {
    calls,

    async connect() {
      return {
        async query(sql, values) {
          calls.push({ sql, values });

          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) {
            return { rows: [] };
          }

          if (sql.includes('INSERT INTO') && failure) {
            throw failure;
          }

          return { rows: rows.shift() || [] };
        },

        release() {
          released = true;
        },
      };
    },

    check(last) {
      assert.equal(calls[0].sql, 'BEGIN');
      assert.equal(calls.at(-1).sql, last);
      assert.equal(released, true);
    },
  };
}

const DETAILS = {
  userId: ID,
  expectedPasswordHash: HASH,
  tokenHash: DIGEST,
};

const userRow = {
  id: ID,
  display_name: USER.displayName,
  app_role: 'member',
};

test('The session repository rechecks credentials and commits a public session record', async () => {
  const pool = database([
    [userRow],
    [{ email: USER.email }],
    [{ session_role: 'member', expires_at: new Date(EXPIRY) }],
  ]);

  const repository = createPostgresSessionRepository(pool);

  assert.deepEqual(
    await repository.createForUser(DETAILS),
    {
      user: PUBLIC_USER,
      expiresAt: EXPIRY,
    },
  );

  assert.deepEqual(pool.calls[2].values, [ID, HASH]);
  assert.deepEqual(pool.calls[3].values, [ID, DIGEST, 'member']);

  pool.check('COMMIT');
});

test('Ineligible accounts or changed credentials produce no session insert', async () => {
  for (const rows of [
    [[]],
    [[userRow], []],
  ]) {
    const pool = database(rows);

    assert.equal(
      await createPostgresSessionRepository(pool)
        .createForUser(DETAILS),
      null,
    );

    assert.equal(
      pool.calls.some(call => call.sql.includes('INSERT INTO')),
      false,
    );

    pool.check('COMMIT');
  }
});

test('A failed session insert rolls back and releases its connection', async () => {
  const failure = Object.assign(
    new Error('Duplicate digest'),
    { code: '23505' },
  );

  const pool = database(
    [[userRow], [{ email: USER.email }]],
    failure,
  );

  await assert.rejects(
    createPostgresSessionRepository(pool)
      .createForUser(DETAILS),
    error => error === failure,
  );

  pool.check('ROLLBACK');

  assert.equal(
    pool.calls.some(call => call.sql === 'COMMIT'),
    false,
  );
});

test('Session lookup and revocation parameterize the digest; malformed input never queries', async () => {
  const calls = [];

  const repository = createPostgresSessionRepository({
    async query(sql, values) {
      calls.push(values);

      return {
        rows: sql.startsWith('DELETE')
          ? []
          : [{
            ...userRow,
            app_role: 'moderator',
            session_role: 'member',
            email: USER.email,
            expires_at: new Date(EXPIRY),
          }],
      };
    },

    connect() {
      assert.fail('Invalid creation must not connect');
    },
  });

  assert.equal(
    await repository.findByTokenHash('bad'),
    null,
  );

  await repository.revoke('bad');

  await assert.rejects(
    repository.createForUser({
      ...DETAILS,
      userId: 'bad',
    }),
    TypeError,
  );

  assert.deepEqual(calls, []);

  assert.deepEqual(
    await repository.findByTokenHash(DIGEST),
    {
      user: PUBLIC_USER,
      expiresAt: EXPIRY,
    },
  );

  await repository.revoke(DIGEST);

  assert.deepEqual(calls, [[DIGEST], [DIGEST]]);
});

test('A user marked moderator still gets member scope from the member password', async () => {
  const user = { ...USER, appRole: 'moderator', administratorPasswordHash: null };
  const f = fixture({ user });
  const result = await f.service.login({ email: user.email, password: PASSWORD });
  assert.equal(result.status, 200);
  const details = f.calls.find(([kind]) => kind === 'create')[1];
  assert.equal(details.sessionRole, 'member');
  assert.equal(details.expectedPasswordHash, HASH);
  assert.equal(details.expectedAdministratorPasswordHash, undefined);

  const noMemberMatch = createLoginService(f.users, f.sessions, {
    verifyPasswordFn: async (password, hash) => hash !== HASH,
  });
  assert.equal((await noMemberMatch.login({ email: user.email, password: PASSWORD })).status, 401);
});

test('Failed moderator credential recheck cannot insert a session', async () => {
  const pool = database([[{ ...userRow, app_role: 'moderator' }], []]);
  const repository = createPostgresSessionRepository(pool);
  const result = await repository.createForUser({
    ...DETAILS,
    sessionRole: 'moderator',
    expectedAdministratorPasswordHash: 'inactive-test-hash',
  });
  assert.equal(result, null);
  assert.equal(pool.calls.some(({sql}) => sql.includes('INSERT INTO')), false);
  assert.ok(pool.calls.some(({values}) => values?.includes('inactive-test-hash')));
  pool.check('COMMIT');
});


test('Both credential checks run sequentially, and a double match gets member scope', async () => {
  const user = { ...USER, appRole: 'moderator', administratorPasswordHash: 'test-administrator-hash' };
  const f = fixture({ user });
  const verified = [];
  let running = 0;
  const verifyPasswordFn = async (_, hash) => {
    assert.equal(running, 0);
    running++;
    await Promise.resolve();
    verified.push(hash);
    running--;
    return true;
  };
  const service = createLoginService(f.users, f.sessions, { verifyPasswordFn });
  const result = await service.login({ email: user.email, password: PASSWORD });
  assert.deepEqual(verified, [HASH, user.administratorPasswordHash]);
  assert.equal(result.user.appRole, 'member');
  assert.equal(f.calls.find(([kind]) => kind === 'create')[1].sessionRole, 'member');
});
