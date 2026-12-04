const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  createUserRepository,
} = require('../repositories/userRepository');

const {
  createVerificationTokenService,
} = require('../services/verificationTokenService');

const {
  createEmailVerificationService,
} = require('../services/emailVerificationService');

const {
  verifyPassword,
} = require('../services/passwordService');

const START = Date.parse('2026-11-30T15:00:00.000Z');
const PASSWORD = 'My final Penguin password 2026!';

const VERIFIED = {
  ok: true,
  status: 200,
  message: 'Email verified.',
};

const INVALID = {
  ok: false,
  status: 400,
  error: {
    code: 'INVALID_VERIFICATION',
    message: 'Verification link is invalid or expired.',
  },
};

async function setup({ realHash = false } = {}) {
  let time = START;
  let sequence = 0;
  const hashedInputs = [];

  const repository = createUserRepository({
    createId: () => `user-${++sequence}`,
    now: () => new Date(time),
  });

  const user = await repository.createUserIfAbsent({
    email: 'test@student.ysu.edu',
    displayName: 'Test Student',
    passwordHash: 'test-only-original-hash',
  });

  const tokens = createVerificationTokenService({
    now: () => time,
  });

  const options = realHash
    ? {}
    : {
        hashPasswordFn: async (password) => {
          hashedInputs.push(password);
          return 'test-only-final-hash';
        },
      };

  return {
    repository,
    tokens,
    user,
    hashedInputs,
    service: createEmailVerificationService(
      repository,
      tokens,
      options,
    ),
    advance(milliseconds) {
      time += milliseconds;
    },
  };
}

test('Valid verification saves a real password hash and verification timestamp', async () => {
  const context = await setup({ realHash: true });
  const { repository, tokens, service, user } = context;

  const { token } = tokens.issue(user.id);
  context.advance(60000);

  assert.deepEqual(
    await service.verifyEmail(token, PASSWORD),
    VERIFIED,
  );

  const saved = await repository.findById(user.id);

  assert.deepEqual(saved, {
    ...user,
    passwordHash: saved.passwordHash,
    emailVerified: true,
    verifiedAt: '2026-11-30T15:01:00.000Z',
  });

  assert.equal(
    await verifyPassword(PASSWORD, saved.passwordHash),
    true,
  );

  assert.equal(
    await verifyPassword(
      'An earlier signup password!',
      saved.passwordHash,
    ),
    false,
  );

  assert.equal(Object.hasOwn(saved, 'password'), false);
});

test('Verification cannot be reused or overwrite an already verified account', async () => {
  const { repository, tokens, service, user } = await setup();
  const { token } = tokens.issue(user.id);

  assert.deepEqual(
    await service.verifyEmail(token, PASSWORD),
    VERIFIED,
  );

  const original = await repository.findById(user.id);

  assert.deepEqual(
    await service.verifyEmail(token, PASSWORD),
    INVALID,
  );

  const another = tokens.issue(user.id);

  assert.deepEqual(
    await service.verifyEmail(another.token, PASSWORD),
    INVALID,
  );

  assert.equal(
    await repository.completeEmailVerification(
      user.id,
      'replacement',
    ),
    false,
  );

  assert.deepEqual(
    await repository.findById(user.id),
    original,
  );
});

test('Invalid and expired links leave the account unchanged without hashing', async () => {
  const context = await setup();

  const {
    repository,
    tokens,
    service,
    user,
    hashedInputs,
  } = context;

  assert.deepEqual(
    await service.verifyEmail('invalid-token', PASSWORD),
    INVALID,
  );

  assert.deepEqual(
    await service.verifyEmail('a'.repeat(64), PASSWORD),
    INVALID,
  );

  const { token } = tokens.issue(user.id);
  context.advance(30 * 60 * 1000);

  assert.deepEqual(
    await service.verifyEmail(token, PASSWORD),
    INVALID,
  );

  assert.deepEqual(hashedInputs, []);
  assert.deepEqual(await repository.findById(user.id), user);
});

test('Invalid passwords leave the account and verification token unchanged', async () => {
  const {
    repository,
    tokens,
    service,
    user,
    hashedInputs,
  } = await setup();

  const { token } = tokens.issue(user.id);

  const expected = {
    ok: false,
    status: 400,
    error: {
      code: 'INVALID_PASSWORD',
      message:
        'Use 15 to 128 characters; the password cannot be only whitespace.',
    },
  };

  for (const password of [
    undefined,
    null,
    42,
    'short',
    ' '.repeat(20),
    'x'.repeat(129),
  ]) {
    assert.deepEqual(
      await service.verifyEmail(token, password),
      expected,
    );
  }

  assert.deepEqual(hashedInputs, []);
  assert.deepEqual(await repository.findById(user.id), user);

  assert.deepEqual(
    await service.verifyEmail(token, PASSWORD),
    VERIFIED,
  );
});

test('Verification changes only the account identified by the token', async () => {
  const { repository, tokens, service, user } = await setup();

  const other = await repository.createUserIfAbsent({
    email: 'other@student.ysu.edu',
    displayName: 'Other Student',
    passwordHash: 'test-only-other-hash',
  });

  const { token } = tokens.issue(user.id);

  assert.deepEqual(
    await service.verifyEmail(token, PASSWORD),
    VERIFIED,
  );

  assert.equal(
    (await repository.findById(user.id)).emailVerified,
    true,
  );

  assert.deepEqual(
    await repository.findById(other.id),
    other,
  );
});

test('Missing and suspended accounts cannot be verified', async () => {
  for (const user of [
    null,
    {
      id: 'user-1',
      emailVerified: false,
      accountStatus: 'suspended',
    },
  ]) {
    const tokens = createVerificationTokenService({
      now: () => START,
    });

    const { token } = tokens.issue('user-1');

    const service = createEmailVerificationService(
      {
        async findById() {
          return user;
        },
        async completeEmailVerification() {
          assert.fail('Must not update this account.');
        },
      },
      tokens,
      {
        hashPasswordFn: async () => {
          assert.fail('Must not hash for this account.');
        },
      },
    );

    assert.deepEqual(
      await service.verifyEmail(token, PASSWORD),
      INVALID,
    );
  }
});

test('Hashing failure propagates without marking the account verified', async () => {
  const { repository, tokens, user } = await setup();
  const failure = new Error('Simulated hashing failure');

  const service = createEmailVerificationService(
    repository,
    tokens,
    {
      hashPasswordFn: async () => {
        throw failure;
      },
    },
  );

  const { token } = tokens.issue(user.id);

  await assert.rejects(
    service.verifyEmail(token, PASSWORD),
    (error) => error === failure,
  );

  assert.deepEqual(await repository.findById(user.id), user);
  assert.equal(tokens.consume(token), null);
});

test('Storage failure propagates instead of reporting successful verification', async () => {
  const { repository, tokens, user } = await setup();
  const failure = new Error('Simulated storage failure');

  const service = createEmailVerificationService(
    {
      ...repository,
      async completeEmailVerification() {
        throw failure;
      },
    },
    tokens,
    {
      hashPasswordFn: async () => 'test-only-final-hash',
    },
  );

  const { token } = tokens.issue(user.id);

  await assert.rejects(
    service.verifyEmail(token, PASSWORD),
    (error) => error === failure,
  );

  assert.deepEqual(await repository.findById(user.id), user);
});