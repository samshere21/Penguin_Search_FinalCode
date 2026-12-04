const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  createVerificationTokenService,
} = require('../services/verificationTokenService');

const START = Date.parse('2026-11-30T15:00:00.000Z');
const LIFETIME = 30 * 60 * 1000;

function setup() {
  let time = START;

  const service = createVerificationTokenService({
    now: () => time,
  });

  return {
    service,
    advance(milliseconds) {
      time += milliseconds;
    },
  };
}

test('Verification tokens are distinct and expire after 30 minutes', () => {
  const { service } = setup();

  const first = service.issue('user-1');
  const second = service.issue('user-2');

  assert.match(first.token, /^[0-9a-f]{64}$/);
  assert.match(second.token, /^[0-9a-f]{64}$/);
  assert.notEqual(first.token, second.token);

  assert.equal(
    first.expiresAt,
    '2026-11-30T15:30:00.000Z',
  );

  assert.equal(second.expiresAt, first.expiresAt);
});

test('A valid verification token returns its user ID only once', () => {
  const { service } = setup();
  const { token } = service.issue('user-1');

  assert.equal(service.consume(token), 'user-1');
  assert.equal(service.consume(token), null);
});

test('A token works before expiry but is rejected at the expiry boundary', () => {
  const first = setup();
  const beforeExpiry = first.service.issue('user-1');

  first.advance(LIFETIME - 1);

  assert.equal(
    first.service.consume(beforeExpiry.token),
    'user-1',
  );

  const second = setup();
  const atExpiry = second.service.issue('user-2');

  second.advance(LIFETIME);

  assert.equal(
    second.service.consume(atExpiry.token),
    null,
  );

  assert.equal(
    second.service.consume(atExpiry.token),
    null,
  );
});

test('Malformed and altered tokens do not consume a valid token', () => {
  const { service } = setup();
  const { token } = service.issue('user-1');

  const altered =
    (token[0] === 'a' ? 'b' : 'a') + token.slice(1);

  for (const value of [
    null,
    undefined,
    42,
    {},
    [],
    '',
    'abc',
    token + '\n',
    altered,
  ]) {
    assert.equal(service.consume(value), null);
  }

  assert.equal(service.consume(token), 'user-1');
});

test('Issuing a replacement token invalidates the earlier token', () => {
  const { service } = setup();

  const oldToken = service.issue('user-1');
  const replacement = service.issue('user-1');

  assert.equal(service.consume(oldToken.token), null);

  assert.equal(
    service.consume(replacement.token),
    'user-1',
  );
});

test('Replacing one user token does not invalidate another user token', () => {
  const { service } = setup();

  service.issue('user-1');

  const otherUser = service.issue('user-2');
  const replacement = service.issue('user-1');

  assert.equal(
    service.consume(otherUser.token),
    'user-2',
  );

  assert.equal(
    service.consume(replacement.token),
    'user-1',
  );
});

test('Independent verification stores cannot consume each other tokens', () => {
  const first = setup();
  const second = setup();

  const { token } = first.service.issue('user-1');

  assert.equal(second.service.consume(token), null);
  assert.equal(first.service.consume(token), 'user-1');
});

test('Missing or invalid user IDs cannot receive verification tokens', () => {
  const { service } = setup();
  const valid = service.issue('user-1');

  for (const value of [
    undefined,
    null,
    '',
    '   ',
    42,
    {},
    [],
  ]) {
    assert.throws(
      () => service.issue(value),
      TypeError,
    );
  }

  assert.equal(service.consume(valid.token), 'user-1');
});