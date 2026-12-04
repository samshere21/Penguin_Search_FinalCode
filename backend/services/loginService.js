const { randomBytes, createHash } = require('node:crypto');
const userRepository = require('../repositories/userRepository');
const { verifyPassword } = require('./passwordService');

const {
  isAllowedUniversityEmail,
} = require('../validation/authValidation');

const {
  createPostgresSessionRepository,
} = require('../repositories/postgresSessionRepository');

// This hash belongs to no account.
const DUMMY_HASH =
  'scrypt$131072$8$1$6914d9613b5a9e74f0d4869b860b186f$2bd8be35d33255bec3c59259d833a82e02f1b12a8183c64e4d1c28026792dda3f14932c652aaba3177f1f37921f6737645b22661771a62298fb315246a31709d';

function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function validToken(token) {
  return (
    typeof token === 'string' &&
    token.length === 64 &&
    !/[^0-9a-f]/.test(token)
  );
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    appRole: user.appRole,
  };
}

function rejectedLogin() {
  return {
    ok: false,
    status: 401,
    error: {
      code: 'INVALID_CREDENTIALS',
      message: 'Unable to sign in with these credentials.',
    },
  };
}

function createLoginService(
  users,
  sessions,
  {
    verifyPasswordFn = verifyPassword,
    createToken = () => randomBytes(32).toString('hex'),
  } = {},
) {
  async function login(input) {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      !isAllowedUniversityEmail(input.email) ||
      typeof input.password !== 'string' ||
      input.password.length === 0 ||
      input.password.length > 256 ||
      !input.password.isWellFormed() ||
      [...input.password].length > 128
    ) {
      return rejectedLogin();
    }

    const user = await users.findByEmail(input.email.trim().toLowerCase(), { forLogin: true });
    const adminHash = user?.appRole === 'moderator' ? user.administratorPasswordHash : null;

    // Keep password work uniform for members, administrators, and unknown emails.
    // Run the two scrypt operations sequentially to bound memory per request.
    const memberMatch = await verifyPasswordFn(input.password, user?.passwordHash || DUMMY_HASH);
    const adminMatch = await verifyPasswordFn(input.password, adminHash || DUMMY_HASH);
    if (!user?.emailVerified || user.accountStatus !== 'active') return rejectedLogin();

    let sessionRole;
    if (memberMatch && user.passwordHash) {
      sessionRole = 'member';
    } else if (adminMatch && adminHash) {
      sessionRole = 'moderator';
    } else {
      return rejectedLogin();
    }

    const token = createToken();

    if (!validToken(token)) {
      throw new Error('Invalid generated session token.');
    }

    // Recheck account eligibility and the password hash when storing
    // the session, in case they changed during password verification.
    const session = await sessions.createForUser({
      userId: user.id,
      expectedPasswordHash: user.passwordHash,
      sessionRole,
      ...(sessionRole === 'moderator' ? { expectedAdministratorPasswordHash: adminHash } : {}),
      tokenHash: digest(token),
    });

    if (!session) return rejectedLogin();

    // Raw token goes only to the successful login caller.
    // Never log it.
    return {
      ok: true,
      status: 200,
      sessionToken: token,
      expiresAt: session.expiresAt,
      user: publicUser(session.user),
    };
  }

  async function authenticate(token) {
    if (!validToken(token)) return null;

    const session = await sessions.findByTokenHash(
      digest(token),
    );

    return session
      ? {
        user: publicUser(session.user),
        expiresAt: session.expiresAt,
      }
      : null;
  }

  async function logout(token) {
    if (validToken(token)) {
      await sessions.revoke(digest(token));
    }

    return { ok: true, status: 204 };
  }

  return {
    login,
    authenticate,
    logout,
  };
}

const sessions = createPostgresSessionRepository({
  connect: () => require('../db').connect(),
  query: (...args) => require('../db').query(...args),
});

const defaultService = createLoginService(
  userRepository,
  sessions,
);

module.exports = {
  ...defaultService,
  createLoginService,
};