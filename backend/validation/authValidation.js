const UNIVERSITY_DOMAINS = new Set([
  'student.ysu.edu',
  'ysu.edu',
]);

const EMAIL_ERROR =
  'Use a valid @student.ysu.edu or @ysu.edu email address.';

const NAME_ERROR =
  'displayName must contain 1 to 80 characters and no control characters.';

const PASSWORD_ERROR =
  'password must contain 15 to 128 characters and cannot be only whitespace.';

function normalizeEmail(email) {
  return typeof email === 'string'
    ? email.trim().toLowerCase()
    : '';
}

function isAllowedUniversityEmail(email) {
  const normalized = normalizeEmail(email);

  if (normalized === '' || normalized.length > 254) {
    return false;
  }

  const parts = normalized.split('@');

  if (parts.length !== 2) {
    return false;
  }

  const [localPart, domain] = parts;

  if (
    !UNIVERSITY_DOMAINS.has(domain) ||
    localPart.length === 0 ||
    localPart.length > 64 ||
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..')
  ) {
    return false;
  }

  // Support unquoted ASCII email usernames, including dots and plus signs.
  return !/[^a-z0-9.!#$%&'*+\/=?^_`{|}~-]/.test(localPart);
}

function isValidRegistrationPassword(password) {
  if (
    typeof password !== 'string' ||
    password.length > 256 ||
    !password.isWellFormed() ||
    password.trim() === ''
  ) {
    return false;
  }

  const characters = [...password].length;

  return characters >= 15 && characters <= 128;
}

function validateRegistration(input) {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input)
  ) {
    return {
      ok: false,
      errors: {
        body: 'Registration details must be a JSON object.',
      },
    };
  }

  const errors = {};

  const displayName = typeof input.displayName === 'string'
    ? input.displayName.trim()
    : '';

  const email = normalizeEmail(input.email);

  if (
    displayName === '' ||
    !displayName.isWellFormed() ||
    [...displayName].length > 80 ||
    /[\u0000-\u001F\u007F]/.test(displayName)
  ) {
    errors.displayName = NAME_ERROR;
  }

  if (!isAllowedUniversityEmail(email)) {
    errors.email = EMAIL_ERROR;
  }

  if (!isValidRegistrationPassword(input.password)) {
    errors.password = PASSWORD_ERROR;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  // Internal data only: hash the password before saving the account.
  // Never send this value object back in an API response.
  return {
    ok: true,
    value: {
      displayName,
      email,
      password: input.password,
    },
  };
}

module.exports = {
  validateRegistration,
  isAllowedUniversityEmail,
  isValidRegistrationPassword,
};