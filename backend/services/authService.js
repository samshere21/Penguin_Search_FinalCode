const userRepository = require('../repositories/userRepository');
const { validateRegistration } = require('../validation/authValidation');
const { hashPassword } = require('./passwordService');

function createAuthService(
  repository,
  { hashPasswordFn = hashPassword } = {},
) {
  async function register(input) {
    const validation = validateRegistration(input);

    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        error: {
          code: 'INVALID_REGISTRATION',
          message: 'Check the registration details.',
          fields: validation.errors,
        },
      };
    }

    const { displayName, email, password } = validation.value;

    // Hash before insertion for both new and already-registered email addresses.
    const passwordHash = await hashPasswordFn(password);

    // An existing account is left intact.
    // Repeated signup must not replace its password.
    await repository.createUserIfAbsent({
      email,
      displayName,
      passwordHash,
    });

    // Same response for new and existing accounts.
    // No credentials are returned.
    // Email delivery will be added in the verification step.
    return {
      ok: true,
      status: 202,
      message: 'Registration request received.',
    };
  }

  return { register };
}

const defaultService = createAuthService(userRepository);

module.exports = {
  register: defaultService.register,
  createAuthService,
};