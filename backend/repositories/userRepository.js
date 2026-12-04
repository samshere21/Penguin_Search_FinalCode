const { randomUUID } = require('node:crypto');
const {
  createPostgresUserRepository,
} = require('./postgresUserRepository');

// Memory repository for isolated tests.
function createUserRepository({
  createId = randomUUID,
  now = () => new Date(),
} = {}) {
  const usersByEmail = new Map();
  const usersById = new Map();

  async function findByEmail(email) {
    if (typeof email !== 'string') {
      return null;
    }

    const user = usersByEmail.get(email.trim().toLowerCase());
    return user ? { ...user } : null;
  }

  async function findById(id) {
    const user = usersById.get(id);
    return user ? { ...user } : null;
  }

  async function createUserIfAbsent({ email, displayName, passwordHash }) {
    const normalizedEmail = email.trim().toLowerCase();

    if (usersByEmail.has(normalizedEmail)) {
      return null;
    }

    const id = createId();

    if (usersById.has(id)) {
      throw new Error('A user with this ID already exists.');
    }

    const user = {
      id,
      email: normalizedEmail,
      displayName,
      passwordHash,
      appRole: 'member',
      accountStatus: 'active',
      emailVerified: false,
      verifiedAt: null,
      createdAt: now().toISOString(),
    };

    usersByEmail.set(normalizedEmail, user);
    usersById.set(id, user);

    return { ...user };
  }

  async function completeEmailVerification(id, passwordHash) {
    const user = usersById.get(id);

    if (
      !user ||
      user.emailVerified ||
      user.accountStatus !== 'active'
    ) {
      return false;
    }

    if (typeof passwordHash !== 'string' || passwordHash.length === 0) {
      throw new TypeError('A password hash is required.');
    }

    const verifiedAt = now().toISOString();

    user.passwordHash = passwordHash;
    user.emailVerified = true;
    user.verifiedAt = verifiedAt;

    return true;
  }

  return {
    findByEmail,
    findById,
    createUserIfAbsent,
    completeEmailVerification,
  };
}

// Application services use PostgreSQL.
// Load the connection pool only when a database operation is requested.
const defaultRepository = createPostgresUserRepository({
  query: (...args) => require('../db').query(...args),
});

module.exports = {
  ...defaultRepository,
  createUserRepository,
};