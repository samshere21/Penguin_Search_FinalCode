const {
  randomBytes,
  scrypt,
  timingSafeEqual,
} = require('node:crypto');

const { promisify } = require('node:util');

const scryptAsync = promisify(scrypt);
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const MAX_PASSWORD_BYTES = 1024;

const SCRYPT_OPTIONS = Object.freeze({
  N: 131072,
  r: 8,
  p: 1,
  maxmem: 256 * 1024 * 1024,
});

const HASH_PREFIX =
  `scrypt$${SCRYPT_OPTIONS.N}$${SCRYPT_OPTIONS.r}$${SCRYPT_OPTIONS.p}`;

function isSupportedPassword(password) {
  return (
    typeof password === 'string' &&
    password.length > 0 &&
    password.length <= MAX_PASSWORD_BYTES &&
    password.isWellFormed() &&
    Buffer.byteLength(password, 'utf8') <= MAX_PASSWORD_BYTES
  );
}

function isExactHex(value, length) {
  return (
    typeof value === 'string' &&
    value.length === length &&
    !/[^0-9a-f]/.test(value)
  );
}

async function hashPassword(password) {
  // Registration will enforce password-strength rules separately.
  if (!isSupportedPassword(password)) {
    throw new TypeError(
      'Password must be nonempty valid text of at most 1024 UTF-8 bytes.'
    );
  }

  const salt = randomBytes(SALT_BYTES);

  const key = await scryptAsync(
    password,
    salt,
    KEY_BYTES,
    SCRYPT_OPTIONS
  );

  return `${HASH_PREFIX}$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  if (
    !isSupportedPassword(password) ||
    typeof storedHash !== 'string' ||
    storedHash.length > 256
  ) {
    return false;
  }

  const parts = storedHash.split('$');

  // Only accept the supported format and work factor.
  if (
    parts.length !== 6 ||
    parts.slice(0, 4).join('$') !== HASH_PREFIX ||
    !isExactHex(parts[4], SALT_BYTES * 2) ||
    !isExactHex(parts[5], KEY_BYTES * 2)
  ) {
    return false;
  }

  const salt = Buffer.from(parts[4], 'hex');
  const expectedKey = Buffer.from(parts[5], 'hex');

  const actualKey = await scryptAsync(
    password,
    salt,
    KEY_BYTES,
    SCRYPT_OPTIONS
  );

  return timingSafeEqual(actualKey, expectedKey);
}

module.exports = {
  hashPassword,
  verifyPassword,
};