const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  createUserRepository,
} = require('../repositories/userRepository');

const {
  createAuthService,
} = require('../services/authService');

const {
  verifyPassword,
} = require('../services/passwordService');

const TEST_TIME = '2026-11-30T15:00:00.000Z';
const TEST_PASSWORD = 'Penguin test passphrase 2026!';

const ACCEPTED = {
  ok: true,
  status: 202,
  message: 'Registration request received.',
};

function registration(changes = {}) {
  return {
    displayName: 'Test Student',
    email: 'penguin-test@student.ysu.edu',
    password: TEST_PASSWORD,
    ...changes,
  };
}

function setup({ realHash = false } = {}) {
  let nextId = 0;
  const hashedInputs = [];

  const repository = createUserRepository({
    createId: () => `user-${++nextId}`,
    now: () => new Date(TEST_TIME),
  });

  // Fast fake for service tests.
  // The first test uses the actual password hasher.
  const options = realHash
    ? {}
    : {
        hashPasswordFn: async (password) => {
          hashedInputs.push(password);
          return `test-only-hash-${hashedInputs.length}`;
        },
      };

  return {
    repository,
    service: createAuthService(repository, options),
    hashedInputs,
  };
}

function expectedUser(passwordHash) {
  return {
    id: 'user-1',
    email: 'penguin-test@student.ysu.edu',
    displayName: 'Test Student',
    passwordHash,
    appRole: 'member',
    accountStatus: 'active',
    emailVerified: false,
    verifiedAt: null,
    createdAt: TEST_TIME,
  };
}

test('Registration stores a real password hash and creates an unverified member', async () => {
  const { repository, service } = setup({ realHash: true });

  const result = await service.register(
    registration({
      displayName: '  Test Student  ',
      email: '  PENGUIN-TEST@STUDENT.YSU.EDU  ',
    }),
  );

  assert.deepEqual(result, ACCEPTED);

  const user = await repository.findByEmail(
    'penguin-test@student.ysu.edu',
  );

  assert.ok(user);
  assert.deepEqual(user, expectedUser(user.passwordHash));
  assert.notEqual(user.passwordHash, TEST_PASSWORD);

  assert.equal(
    await verifyPassword(TEST_PASSWORD, user.passwordHash),
    true,
  );

  assert.equal(Object.hasOwn(user, 'password'), false);
});

test('Invalid registration is rejected before hashing or storing credentials', async () => {
  const { repository, service, hashedInputs } = setup();

  const result = await service.register(
    registration({ email: 'person@gmail.com' }),
  );

  assert.deepEqual(result, {
    ok: false,
    status: 400,
    error: {
      code: 'INVALID_REGISTRATION',
      message: 'Check the registration details.',
      fields: {
        email: 'Use a valid @student.ysu.edu or @ysu.edu email address.',
      },
    },
  });

  assert.deepEqual(hashedInputs, []);

  assert.equal(
    await repository.findByEmail('person@gmail.com'),
    null,
  );

  assert.equal(await repository.findById('user-1'), null);
});

test('Duplicate emails get the same response without replacing the existing account', async () => {
  const { repository, service, hashedInputs } = setup();

  const first = await service.register(registration());
  const original = await repository.findById('user-1');

  const differentPassword = 'A different test passphrase 2026!';

  const second = await service.register(
    registration({
      email: '  PENGUIN-TEST@STUDENT.YSU.EDU  ',
      displayName: 'Replacement Name',
      password: differentPassword,
    }),
  );

  assert.deepEqual(first, ACCEPTED);
  assert.deepEqual(second, ACCEPTED);

  assert.deepEqual(
    await repository.findById('user-1'),
    original,
  );

  assert.equal(await repository.findById('user-2'), null);

  assert.deepEqual(hashedInputs, [
    TEST_PASSWORD,
    differentPassword,
  ]);
});

test('Client-supplied privileges and verification flags do not change account defaults', async () => {
  const { repository, service } = setup();

  const result = await service.register(
    registration({
      id: 'chosen-id',
      appRole: 'moderator',
      role: 'admin',
      accountStatus: 'suspended',
      emailVerified: true,
      verifiedAt: TEST_TIME,
      passwordHash: 'client-chosen-hash',
    }),
  );

  assert.deepEqual(result, ACCEPTED);

  assert.deepEqual(
    await repository.findById('user-1'),
    expectedUser('test-only-hash-1'),
  );

  assert.equal(await repository.findById('chosen-id'), null);
});

test('Concurrent registrations for the same email create only one account', async () => {
  const { repository, service } = setup();

  const results = await Promise.all([
    service.register(registration()),
    service.register(
      registration({
        email: 'PENGUIN-TEST@STUDENT.YSU.EDU',
      }),
    ),
  ]);

  assert.deepEqual(results, [ACCEPTED, ACCEPTED]);

  const user = await repository.findByEmail(
    'penguin-test@student.ysu.edu',
  );

  assert.ok(user);
  assert.equal(user.id, 'user-1');
  assert.equal(user.emailVerified, false);
  assert.equal(await repository.findById('user-2'), null);
});

test('Repository reads are copies and separate stores remain isolated', async () => {
  const first = setup();
  const second = setup();

  await first.service.register(registration());

  const original = expectedUser('test-only-hash-1');

  const byEmail = await first.repository.findByEmail(
    'penguin-test@student.ysu.edu',
  );

  byEmail.emailVerified = true;

  assert.deepEqual(
    await first.repository.findById('user-1'),
    original,
  );

  const byId = await first.repository.findById('user-1');
  byId.passwordHash = 'changed';

  assert.deepEqual(
    await first.repository.findByEmail(
      'penguin-test@student.ysu.edu',
    ),
    original,
  );

  assert.equal(
    await second.repository.findByEmail(
      'penguin-test@student.ysu.edu',
    ),
    null,
  );
});

test('Hashing failures propagate without creating an account', async () => {
  const { repository } = setup();
  const failure = new Error('Simulated hashing failure');

  const service = createAuthService(repository, {
    hashPasswordFn: async () => {
      throw failure;
    },
  });

  await assert.rejects(
    service.register(registration()),
    (error) => error === failure,
  );

  assert.equal(
    await repository.findByEmail('penguin-test@student.ysu.edu'),
    null,
  );
});

test('Storage failures propagate without reporting a successful registration', async () => {
  const failure = new Error('Simulated storage failure');

  const service = createAuthService(
    {
      async createUserIfAbsent() {
        throw failure;
      },
    },
    {
      hashPasswordFn: async () => 'test-only-hash',
    },
  );

  await assert.rejects(
    service.register(registration()),
    (error) => error === failure,
  );
});