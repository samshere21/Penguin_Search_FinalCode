const userRepository = require('../repositories/userRepository');
const verificationTokens = require('./verificationTokenService');
const { hashPassword } = require('./passwordService');

const {
  isValidRegistrationPassword,
} = require('../validation/authValidation');

const {
  validToken,
} = require('./postgresVerificationService');

function invalidLink() {
  return {
    ok: false,
    status: 400,
    error: {
      code: 'INVALID_VERIFICATION',
      message: 'Verification link is invalid or expired.',
    },
  };
}

function createEmailVerificationService(
  repository,
  tokens,
  { hashPasswordFn = hashPassword } = {},
) {
  async function verifyEmail(token, password) {
    if (!isValidRegistrationPassword(password)) {
      return {
        ok: false,
        status: 400,
        error: {
          code: 'INVALID_PASSWORD',
          message:
            'Use 15 to 128 characters; the password cannot be only whitespace.',
        },
      };
    }

    let completed;

    if (typeof tokens.complete === 'function') {
      // PostgreSQL path:
      // hash first, then consume and verify in one transaction.
      if (!validToken(token)) return invalidLink();

      const passwordHash = await hashPasswordFn(password);

      completed = await tokens.complete(token, passwordHash);
    } else {
      // Existing memory-test path.
      // This path does not provide database atomicity.
      const userId = await tokens.consume(token);

      if (!userId) return invalidLink();

      const user = await repository.findById(userId);

      if (
        !user ||
        user.emailVerified ||
        user.accountStatus !== 'active'
      ) {
        return invalidLink();
      }

      const passwordHash = await hashPasswordFn(password);

      completed = await repository.completeEmailVerification(
        userId,
        passwordHash,
      );
    }

    if (!completed) return invalidLink();

    return {
      ok: true,
      status: 200,
      message: 'Email verified.',
    };
  }

  return { verifyEmail };
}

const defaultService = createEmailVerificationService(
  userRepository,
  verificationTokens,
);

module.exports = {
  verifyEmail: defaultService.verifyEmail,
  createEmailVerificationService,
};