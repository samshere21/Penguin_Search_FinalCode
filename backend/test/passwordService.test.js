const { test, before } = require('node:test');
const assert = require('node:assert/strict');

const {
  hashPassword,
  verifyPassword,
} = require('../services/passwordService');

// Fictional password used only by automated tests.
const TEST_PASSWORD = 'Penguin test passphrase 2026!';
let storedHash;

before(async () => {
  storedHash = await hashPassword(TEST_PASSWORD);
});

test('Hashes use the expected format and a fresh random salt', async () => {
  const secondHash = await hashPassword(TEST_PASSWORD);

  const pattern =
    /^scrypt\$131072\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/;

  assert.match(storedHash, pattern);
  assert.match(secondHash, pattern);

  assert.notEqual(storedHash, TEST_PASSWORD);
  assert.equal(storedHash.includes(TEST_PASSWORD), false);

  assert.notEqual(storedHash, secondHash);

  assert.notEqual(
    storedHash.split('$')[4],
    secondHash.split('$')[4]
  );
});

test('The correct password matches its stored hash', async () => {
  assert.equal(
    await verifyPassword(TEST_PASSWORD, storedHash),
    true
  );
});

test('An incorrect password does not match', async () => {
  assert.equal(
    await verifyPassword(
      'A different test passphrase!',
      storedHash
    ),
    false
  );
});

test('Unicode and leading or trailing spaces are preserved', async () => {
  const password = '  Café 🎒 test passphrase 2026  ';
  const hash = await hashPassword(password);

  assert.equal(await verifyPassword(password, hash), true);

  assert.equal(
    await verifyPassword(password.trim(), hash),
    false
  );
});

test('Invalid password inputs are rejected', async () => {
  const invalidInputs = [
    undefined,
    null,
    42,
    [],
    {},
    '',
    '\uD800',
    'x'.repeat(1025),
  ];

  for (const password of invalidInputs) {
    await assert.rejects(hashPassword(password), {
      name: 'TypeError',
      message:
        'Password must be nonempty valid text of at most 1024 UTF-8 bytes.',
    });

    assert.equal(
      await verifyPassword(password, storedHash),
      false
    );
  }
});

test('Malformed hashes and unsupported work factors return false', async () => {
  const invalidHashes = [
    undefined,
    null,
    123,
    {},
    '',
    'not-a-password-hash',
    storedHash.replace('scrypt$', 'unknown$'),
    storedHash.replace('$131072$', '$1048576$'),
    storedHash.slice(0, -2),
    `${storedHash.slice(0, -1)}g`,
    `${storedHash}\n`,
    `${storedHash}$extra`,
  ];

  for (const hash of invalidHashes) {
    assert.equal(
      await verifyPassword(TEST_PASSWORD, hash),
      false
    );
  }
});

test('The UTF-8 byte limit is accepted exactly and rejects excess input', async () => {
  const password = '🎒'.repeat(256);

  assert.equal(
    Buffer.byteLength(password, 'utf8'),
    1024
  );

  const hash = await hashPassword(password);

  assert.equal(await verifyPassword(password, hash), true);

  await assert.rejects(hashPassword(`${password}x`), {
    name: 'TypeError',
    message:
      'Password must be nonempty valid text of at most 1024 UTF-8 bytes.',
  });

  assert.equal(
    await verifyPassword(`${password}x`, hash),
    false
  );
});

test('A changed hash value does not match the original password', async () => {
  const replacement = storedHash.endsWith('0') ? '1' : '0';
  const changedHash = storedHash.slice(0, -1) + replacement;

  assert.equal(
    await verifyPassword(TEST_PASSWORD, changedHash),
    false
  );
});