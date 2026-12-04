const express = require('express');

function createAuthRoutes(auth, { now = Date.now } = {}) {
  const router = express.Router();
  const attempts = new Map();
  const windowMs = 15 * 60 * 1000;
  let runningLogins = 0;

  function fail(res, status, code, message) {
    return res.status(status).json({
      error: { code, message },
    });
  }

  function noCache(req, res, next) {
    res.set('Cache-Control', 'no-store');
    next();
  }

  function readToken(req) {
    const headers = req.rawHeaders;
    let count = 0;

    for (let i = 0; i < headers.length; i += 2) {
      if (headers[i].toLowerCase() === 'authorization') {
        count += 1;
      }
    }

    if (count !== 1) return null;

    const match = /^Bearer ([0-9a-f]{64})$/i.exec(
      req.get('authorization') || '',
    );

    // Tokens themselves use lowercase hexadecimal.
    return match && match[1] === match[1].toLowerCase()
      ? match[1]
      : null;
  }

  function unauthorized(res) {
    res.set('WWW-Authenticate', 'Bearer');

    return fail(
      res,
      401,
      'AUTHENTICATION_REQUIRED',
      'Please sign in to continue.',
    );
  }

  async function requireAuth(req, res, next) {
    res.set('Cache-Control', 'no-store');

    const token = readToken(req);
    if (!token) return unauthorized(res);

    const session = await auth.authenticate(token);
    if (!session) return unauthorized(res);

    req.auth = session;
    next();
  }

  function limitLogin(req, res, next) {
    const timestamp = now();

    for (const [key, entry] of attempts) {
      if (entry.resetAt <= timestamp) {
        attempts.delete(key);
      }
    }

    // Forwarded headers cannot change this local-server limit.
    const key = req.socket.remoteAddress || 'unknown';
    let entry = attempts.get(key);

    if (!entry) {
      if (attempts.size >= 1000) {
        res.set('Retry-After', '60');

        return fail(
          res,
          503,
          'LOGIN_BUSY',
          'Please try again later.',
        );
      }

      entry = {
        count: 0,
        resetAt: timestamp + windowMs,
      };

      attempts.set(key, entry);
    }

    if (entry.count >= 10) {
      const seconds = Math.max(
        1,
        Math.ceil((entry.resetAt - timestamp) / 1000),
      );

      res.set('Retry-After', String(seconds));

      return fail(
        res,
        429,
        'LOGIN_RATE_LIMITED',
        'Too many login attempts. Please try again later.',
      );
    }

    entry.count += 1;
    next();
  }

  router.use(noCache);

  router.post(
    '/login',
    limitLogin,
    (req, res, next) => {
      if (!req.is('application/json')) {
        return fail(
          res,
          415,
          'JSON_REQUIRED',
          'Send an application/json request body.',
        );
      }

      next();
    },
    express.json({
      limit: '4kb',
      inflate: false,
    }),
    async (req, res) => {
      if (runningLogins >= 2) {
        res.set('Retry-After', '1');

        return fail(
          res,
          503,
          'LOGIN_BUSY',
          'Please try again later.',
        );
      }

      runningLogins += 1;

      try {
        const result = await auth.login(req.body);

        if (!result.ok) {
          return res.status(result.status).json({
            error: result.error,
          });
        }

        return res.status(200).json({
          tokenType: 'Bearer',
          accessToken: result.sessionToken,
          expiresAt: result.expiresAt,
          user: result.user,
        });
      } finally {
        runningLogins -= 1;
      }
    },
  );

  router.get('/me', requireAuth, (req, res) => {
    res.json({
      user: req.auth.user,
      expiresAt: req.auth.expiresAt,
    });
  });

  router.post('/logout', async (req, res) => {
    const token = readToken(req);
    if (!token) return unauthorized(res);

    await auth.logout(token);

    res.status(204).end();
  });

  return { router, requireAuth };
}

module.exports = { createAuthRoutes };