const express = require('express');
const { randomBytes } = require('node:crypto');
const { createMailTransport } = require('../config/mailTransport');
const { createPostgresUserRepository } = require('../repositories/postgresUserRepository');
const { createAuthService } = require('../services/authService');
const { hashPassword } = require('../services/passwordService');
const { createPostgresVerificationService, signupToken } = require('../services/postgresVerificationService');
const { isAllowedUniversityEmail, validateRegistration } = require('../validation/authValidation');

const accepted = { message: 'If this address is eligible, check your YSU email for a verification code.' };
const windowMs = 15 * 60 * 1000;

function mailFailure(error) {
  if (error.code === 'MAIL_CONFIGURATION_ERROR') return 'Check SMTP_USER and SMTP_APP_PASSWORD in the backend terminal.';
  if (error.code === 'EAUTH') return 'Gmail rejected the project email login. Check the Gmail app password.';
  if (error.code === 'EENVELOPE') return 'The mail server did not accept the verification email.';
  return 'Could not confirm mail delivery. Run node scripts/checkMail.js in the backend terminal.';
}

function closeTransport(transport) {
  try {
    transport.close();
  } catch {
    console.warn('Signup email: Could not close the mail connection.');
  }
}

async function deliver(transport, email, code) {
  const groups = code.toUpperCase().match(/.{4}/g).join(' ');
  const result = await transport.sendMail({
    to: { address: email },
    subject: 'Your Penguin Search verification code',
    text: [
      'Enter this code in the Penguin Search app to verify your YSU email and finish creating your account.',
      '', groups, '',
      'It expires in 30 minutes. Use the most recent code you requested.',
      'If you did not request an account, you can ignore this email.',
    ].join('\n'),
  });
  if (!result.accepted?.some(address => typeof address === 'string' && address.toLowerCase() === email)) {
    const error = new Error('Recipient not accepted');
    error.code = 'EENVELOPE';
    throw error;
  }
}

function createSignupRoutes(database, { makeTransport = createMailTransport, now = Date.now } = {}) {
  const router = express.Router();
  const users = createPostgresUserRepository(database);
  const registration = createAuthService(users);
  const tokens = createPostgresVerificationService(database);
  const attempts = new Map();
  let running = 0;
  let deliveries = 0;

  function fail(res, status, code, message, fields) {
    return res.status(status).json({ error: { code, message, fields } });
  }

  function limit(req, res, next) {
    res.set('Cache-Control', 'no-store');
    if (!req.is('application/json')) {
      return fail(res, 415, 'JSON_REQUIRED', 'Send an application/json request body.');
    }
    const time = now();
    for (const [key, bucket] of attempts) {
      if (bucket.until <= time) attempts.delete(key);
    }
    // The route's canonical path also covers Express aliases (case, trailing slash).
    const key = req.route.path + '/' + req.socket.remoteAddress;
    const bucket = attempts.get(key) || { count: 0, until: time + windowMs };
    if (bucket.count >= 10) {
      res.set('Retry-After', String(Math.ceil((bucket.until - time) / 1000)));
      return fail(res, 429, 'SIGNUP_RATE_LIMITED', 'Too many attempts. Please try again later.');
    }
    const mailBusy = req.route.path === '/register' && running + deliveries >= 8;
    if ((!attempts.has(key) && attempts.size >= 1000) || running >= 2 || mailBusy) {
      res.set('Retry-After', '5');
      return fail(res, 503, 'SIGNUP_BUSY', 'Signup is busy. Please try again in a moment.');
    }
    bucket.count += 1;
    attempts.set(key, bucket);
    next();
  }

  const json = express.json({ limit: '4kb', inflate: false });
  function post(path, handler) {
    router.post(path, json, limit, async (req, res) => {
      running += 1;
      try {
        await handler(req, res);
      } finally {
        running -= 1;
      }
    });
  }

  post('/register', async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!isAllowedUniversityEmail(email)) {
      return fail(res, 400, 'INVALID_REGISTRATION', 'Use a valid YSU email address.', {
        email: 'Use a valid @student.ysu.edu or @ysu.edu email address.',
      });
    }

    let transport;
    try {
      // Check local configuration for every address, including existing accounts.
      transport = makeTransport();
    } catch (error) {
      console.warn('Signup email: ' + mailFailure(error));
      return fail(res, 503, 'SIGNUP_UNAVAILABLE', 'Verification email is currently unavailable. Please try again later.');
    }
    let queued = false;
    try {
      // A pending credential is unusable. The mailbox owner sets the public
      // name and final password when redeeming the emailed code.
      await registration.register({
        email, displayName: 'Pending member', password: randomBytes(32).toString('hex'),
      });
      const user = await users.findByEmail(email);
      if (user && !user.emailVerified && user.accountStatus === 'active') {
        const issued = await tokens.issue(user.id, email);
        if (issued) {
          queued = true;
          deliveries += 1;
          // Acknowledgement is identical for new, known and ineligible mailboxes.
          // SMTP diagnostics belong in the backend terminal, without addresses or codes.
          void deliver(transport, email, issued.token)
            .then(() => console.log('Signup email: Gmail accepted the message for delivery.'))
            .catch(error => console.warn('Signup email: ' + mailFailure(error)))
            .finally(() => {
              deliveries -= 1;
              closeTransport(transport);
            });
        }
      }
      return res.status(202).json(accepted);
    } finally {
      if (!queued) closeTransport(transport);
    }
  });

  post('/verify-email', async (req, res) => {
    const check = validateRegistration(req.body);
    if (!check.ok) {
      return fail(res, 400, 'INVALID_REGISTRATION', 'Check the account details.', check.errors);
    }
    const { email, displayName, password } = check.value;
    const raw = typeof req.body.token === 'string' ? req.body.token.trim() : '';
    const code = raw.replace(/[ -]/g, '').toLowerCase();
    if (/^[0-9a-f]{16}$/.test(code)) {
      const verified = await tokens.complete(signupToken(email, code), await hashPassword(password), displayName);
      if (verified) return res.status(200).json({ message: 'Email verified.' });
    }
    return fail(res, 400, 'INVALID_VERIFICATION', 'The code is invalid or expired. Check your most recent email.');
  });

  return router;
}

module.exports = { createSignupRoutes };
