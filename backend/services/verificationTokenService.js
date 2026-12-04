const { randomBytes, createHash } = require('node:crypto');

const {
  createPostgresVerificationService,
} = require('./postgresVerificationService');

const TOKEN_LIFETIME_MS = 30 * 60 * 1000;

// Memory factory retained for isolated tests.
function createVerificationTokenService({ now = Date.now } = {}) {
  const records = new Map();

  function digest(token) {
    return createHash('sha256').update(token).digest('hex');
  }

  function currentTime() {
    const value = now();

    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(
        'Clock must return milliseconds since the Unix epoch.',
      );
    }

    return value;
  }

  function issue(userId) {
    if (typeof userId !== 'string' || userId.trim() === '') {
      throw new TypeError('A nonempty user ID is required.');
    }

    const ownerId = userId.trim();
    const timestamp = currentTime();
    const expiresAt = timestamp + TOKEN_LIFETIME_MS;
    const expiryText = new Date(expiresAt).toISOString();
    const token = randomBytes(32).toString('hex');

    for (const [key, record] of records) {
      if (
        record.expiresAt <= timestamp ||
        record.userId === ownerId
      ) {
        records.delete(key);
      }
    }

    records.set(digest(token), {
      userId: ownerId,
      expiresAt,
    });

    return {
      token,
      expiresAt: expiryText,
    };
  }

  function consume(token) {
    if (
      typeof token !== 'string' ||
      token.length !== 64 ||
      /[^0-9a-f]/.test(token)
    ) {
      return null;
    }

    const key = digest(token);
    const record = records.get(key);

    if (!record) return null;

    const timestamp = currentTime();

    records.delete(key);

    if (record.expiresAt <= timestamp) return null;

    return record.userId;
  }

  return { issue, consume };
}

// Application operations use PostgreSQL.
// Tests can still inject the memory factory above.
const defaultService = createPostgresVerificationService({
  connect: () => require('../db').connect(),
});

module.exports = {
  issue: defaultService.issue,
  complete: defaultService.complete,
  createVerificationTokenService,
};