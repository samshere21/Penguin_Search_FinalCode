const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  validateRegistration,
} = require('../validation/authValidation');

// Test data only. These tests do not send email.
const TEST_PASSWORD = 'Penguin test passphrase 2026!';

const EMAIL_ERROR =
  'Use a valid @student.ysu.edu or @ysu.edu email address.';

const NAME_ERROR =
  'displayName must contain 1 to 80 characters and no control characters.';

const PASSWORD_ERROR =
  'password must contain 15 to 128 characters and cannot be only whitespace.';

function validRegistration(changes = {}) {
  return {
    displayName: 'Test Student',
    email: 'penguin-test@student.ysu.edu',
    password: TEST_PASSWORD,
    ...changes,
  };
}

function expectFieldError(field, input, message) {
  assert.deepEqual(
    validateRegistration(
      validRegistration({ [field]: input })
    ),
    {
      ok: false,
      errors: { [field]: message },
    }
  );
}

test('Student registration trims name and email without changing the input', () => {
  const input = validRegistration({
    displayName: '  Test Student  ',
    email: '  PENGUIN-TEST@STUDENT.YSU.EDU  ',
  });

  const original = { ...input };

  assert.deepEqual(validateRegistration(input), {
    ok: true,
    value: validRegistration(),
  });

  assert.deepEqual(input, original);
});

test('Faculty and staff email addresses are accepted', () => {
  const input = validRegistration({
    email: '  PENGUIN-TEST@YSU.EDU  ',
  });

  assert.deepEqual(validateRegistration(input), {
    ok: true,
    value: validRegistration({
      email: 'penguin-test@ysu.edu',
    }),
  });
});

test('External addresses and misleading university domains are rejected', () => {
  for (const email of [
    'person@gmail.com',
    'person@evilysu.edu',
    'person@ysu.edu.attacker.test',
    'person@student.ysu.edu.attacker.test',
    'person@sub.ysu.edu',
    'person@student-ysu.edu',
    'person@\u0443su.edu', // Cyrillic lookalike letter.
  ]) {
    expectFieldError('email', email, EMAIL_ERROR);
  }
});

test('Email syntax and username length are checked', () => {
  const accepted = validRegistration({
    email: `${'a'.repeat(64)}@ysu.edu`,
  });

  assert.deepEqual(validateRegistration(accepted), {
    ok: true,
    value: accepted,
  });

  for (const email of [
    undefined,
    null,
    42,
    [],
    '',
    'personysu.edu',
    'person@@ysu.edu',
    'person@ysu.edu@attacker.test',
    '.person@ysu.edu',
    'person.@ysu.edu',
    'per..son@ysu.edu',
    'per son@ysu.edu',
    'person\n@ysu.edu',
    'person@ysu.edu\r\nBcc:other@example.org',
    `${'a'.repeat(65)}@ysu.edu`,
  ]) {
    expectFieldError('email', email, EMAIL_ERROR);
  }
});

test('Display names accept Unicode and enforce length and text rules', () => {
  const accepted = validRegistration({
    displayName: '名'.repeat(80),
  });

  assert.deepEqual(validateRegistration(accepted), {
    ok: true,
    value: accepted,
  });

  for (const displayName of [
    undefined,
    null,
    42,
    [],
    '',
    '   ',
    '名'.repeat(81),
    'Test\u0000Student',
    'Test\nStudent',
    '\uD800',
  ]) {
    expectFieldError(
      'displayName',
      displayName,
      NAME_ERROR
    );
  }
});

test('Passwords enforce character limits while preserving Unicode and spaces', () => {
  for (const password of [
    'x'.repeat(15),
    '🎒'.repeat(128),
    '  Café test passphrase 2026  ',
  ]) {
    const input = validRegistration({ password });

    assert.deepEqual(validateRegistration(input), {
      ok: true,
      value: input,
    });
  }

  for (const password of [
    undefined,
    null,
    42,
    [],
    '',
    ' '.repeat(20),
    'x'.repeat(14),
    'x'.repeat(129),
    '\uD800' + 'x'.repeat(15),
  ]) {
    expectFieldError(
      'password',
      password,
      PASSWORD_ERROR
    );
  }
});

test('Invalid bodies and missing fields produce errors without returning values', () => {
  for (const input of [
    undefined,
    null,
    [],
    false,
    42,
    'registration',
  ]) {
    assert.deepEqual(validateRegistration(input), {
      ok: false,
      errors: {
        body: 'Registration details must be a JSON object.',
      },
    });
  }

  assert.deepEqual(validateRegistration({}), {
    ok: false,
    errors: {
      displayName: NAME_ERROR,
      email: EMAIL_ERROR,
      password: PASSWORD_ERROR,
    },
  });
});

test('Submitted IDs, roles, verification flags, and password hashes are excluded', () => {
  const input = validRegistration({
    id: 'client-chosen-id',
    role: 'admin',
    appRole: 'moderator',
    emailVerified: true,
    verifiedAt: '2026-11-20T00:00:00.000Z',
    passwordHash: 'client-supplied-hash',
  });

  assert.deepEqual(validateRegistration(input), {
    ok: true,
    value: validRegistration(),
  });
});