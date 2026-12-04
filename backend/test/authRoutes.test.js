const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');

const { createAuthRoutes } = require('../routes/authRoutes');
const { errorHandler } = require('../middleware/errorHandlers');

const token = 'a'.repeat(64);

const user = {
  id: 'test-user',
  email: 'test@student.ysu.edu',
  displayName: 'Test Student',
  appRole: 'member',
};

const expiresAt = '2026-12-02T12:00:00.000Z';

const success = {
  ok: true,
  status: 200,
  sessionToken: token,
  user,
  expiresAt,
};

const rejected = {
  ok: false,
  status: 401,
  error: {
    code: 'INVALID_CREDENTIALS',
    message: 'Unable to sign in with these credentials.',
  },
};

async function setup(t, overrides = {}, options = {}) {
  const calls = {
    login: 0,
    protected: 0,
  };

  let revoked = false;

  // Test fixtures only: no real accounts or database changes.
  const auth = {
    async login(body) {
      calls.login += 1;
      calls.body = body;
      return success;
    },

    async authenticate(value) {
      return value === token && !revoked
        ? { user, expiresAt }
        : null;
    },

    async logout(value) {
      calls.revokedToken = value;
      revoked = true;
    },

    ...overrides,
  };

  const app = express();

  const { router, requireAuth } = createAuthRoutes(
    auth,
    options,
  );

  app.use('/api/auth', router);

  app.get('/protected', requireAuth, (req, res) => {
    calls.protected += 1;

    res.json({
      id: req.auth.user.id,
    });
  });

  app.use(errorHandler);

  const server = app.listen(0, '127.0.0.1');

  t.after(
    () => new Promise((resolve) => server.close(resolve)),
  );

  await once(server, 'listening');

  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    calls,

    request: (path, requestOptions = {}) =>
      fetch(base + path, {
        ...requestOptions,
        signal: AbortSignal.timeout(5000),
      }),
  };
}

function loginOptions(
  body = {
    email: user.email,
    password: 'example password for tests',
  },
) {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  };
}

const authorized = {
  headers: {
    Authorization: `Bearer ${token}`,
  },
};

test('Login returns the session contract and disables caching', async (t) => {
  const api = await setup(t);

  const response = await api.request(
    '/api/auth/login',
    loginOptions(),
  );

  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get('cache-control'),
    'no-store',
  );

  assert.deepEqual(await response.json(), {
    tokenType: 'Bearer',
    accessToken: token,
    expiresAt,
    user,
  });

  assert.equal(
    api.calls.body.password,
    'example password for tests',
  );
});

test('Rejected credentials return 401 without a token', async (t) => {
  const api = await setup(t, {
    async login() {
      return rejected;
    },
  });

  const response = await api.request(
    '/api/auth/login',
    loginOptions(),
  );

  assert.equal(response.status, 401);

  assert.deepEqual(await response.json(), {
    error: rejected.error,
  });
});

test('Login rejects non-JSON, malformed JSON, and oversized bodies before authentication', async (t) => {
  const api = await setup(t);

  const cases = [
    [
      {
        method: 'POST',
        body: 'hello',
      },
      415,
    ],
    [
      {
        ...loginOptions(),
        body: '{',
      },
      400,
    ],
    [
      loginOptions({
        password: 'x'.repeat(5000),
      }),
      413,
    ],
  ];

  for (const [options, status] of cases) {
    const response = await api.request(
      '/api/auth/login',
      options,
    );

    assert.equal(response.status, status);
    assert.ok((await response.json()).error);
  }

  assert.equal(api.calls.login, 0);
});

test('Current user comes from the authenticated session', async (t) => {
  const api = await setup(t);

  const response = await api.request(
    '/api/auth/me?userId=someone-else',
    authorized,
  );

  assert.equal(response.status, 200);

  assert.deepEqual(await response.json(), {
    user,
    expiresAt,
  });
});

test('Missing, invalid, and unknown tokens cannot access current user or protected data', async (t) => {
  const api = await setup(t);

  const headers = [
    '',
    'Basic abc',
    `Bearer ${'b'.repeat(64)}`,
  ];

  for (const header of headers) {
    for (const path of ['/api/auth/me', '/protected']) {
      const response = await api.request(path, {
        headers: {
          Authorization: header,
        },
      });

      assert.equal(response.status, 401);

      assert.equal(
        (await response.json()).error.code,
        'AUTHENTICATION_REQUIRED',
      );
    }
  }

  assert.equal(api.calls.protected, 0);
});

test('Query parameters and cookies cannot substitute for a bearer header', async (t) => {
  const api = await setup(t);

  const response = await api.request(
    `/protected?accessToken=${token}`,
    {
      headers: {
        Cookie: `accessToken=${token}`,
      },
    },
  );

  assert.equal(response.status, 401);
  assert.equal(api.calls.protected, 0);
});

test('Protected handler receives the authenticated user identity', async (t) => {
  const api = await setup(t);

  const response = await api.request(
    '/protected?ownerId=someone-else',
    authorized,
  );

  assert.equal(response.status, 200);

  assert.deepEqual(await response.json(), {
    id: user.id,
  });
});

test('Logout revokes the supplied token and repeated logout remains successful', async (t) => {
  const api = await setup(t);

  for (let i = 0; i < 2; i += 1) {
    const response = await api.request(
      '/api/auth/logout',
      {
        ...authorized,
        method: 'POST',
      },
    );

    assert.equal(response.status, 204);
    assert.equal(await response.text(), '');
  }

  assert.equal(api.calls.revokedToken, token);

  const afterLogout = await api.request(
    '/api/auth/me',
    authorized,
  );

  assert.equal(afterLogout.status, 401);
});

test('Login limit ignores forwarded IP headers and resets after its window', async (t) => {
  let time = 0;

  const api = await setup(
    t,
    {},
    {
      now: () => time,
    },
  );

  for (let i = 0; i < 10; i += 1) {
    const response = await api.request(
      '/api/auth/login',
      loginOptions(),
    );

    assert.equal(response.status, 200);
  }

  const options = loginOptions();
  options.headers['X-Forwarded-For'] = '203.0.113.50';

  const blocked = await api.request(
    '/api/auth/login',
    options,
  );

  assert.equal(blocked.status, 429);
  assert.equal(
    blocked.headers.get('retry-after'),
    '900',
  );

  assert.equal(api.calls.login, 10);

  time = 900000;

  const afterWindow = await api.request(
    '/api/auth/login',
    loginOptions(),
  );

  assert.equal(afterWindow.status, 200);
});

test('Login concurrency is bounded and slots are released after failures', async (t) => {
  let started = 0;
  let bothStarted;

  const ready = new Promise((resolve) => {
    bothStarted = resolve;
  });

  const releases = [];

  const api = await setup(t, {
    async login() {
      started += 1;

      if (started > 2) return success;

      const pending = new Promise((resolve) => {
        releases.push(resolve);
      });

      if (started === 2) bothStarted();

      await pending;

      throw new Error('private failure');
    },
  });

  const first = api.request(
    '/api/auth/login',
    loginOptions(),
  );

  const second = api.request(
    '/api/auth/login',
    loginOptions(),
  );

  await ready;

  try {
    const busy = await api.request(
      '/api/auth/login',
      loginOptions(),
    );

    assert.equal(busy.status, 503);
  } finally {
    releases.forEach((release) => release());
  }

  const responses = await Promise.all([first, second]);

  for (const response of responses) {
    assert.equal(response.status, 500);

    assert.equal(
      (await response.json()).error.code,
      'INTERNAL_ERROR',
    );
  }

  const recovered = await api.request(
    '/api/auth/login',
    loginOptions(),
  );

  assert.equal(recovered.status, 200);
});

test('Authentication and logout storage failures do not report success or expose details', async (t) => {
  const api = await setup(t, {
    async authenticate() {
      throw new Error('private database detail');
    },

    async logout() {
      throw new Error('private database detail');
    },
  });

  const cases = [
    ['/api/auth/me', 'GET'],
    ['/api/auth/logout', 'POST'],
  ];

  for (const [path, method] of cases) {
    const response = await api.request(path, {
      ...authorized,
      method,
    });

    assert.equal(response.status, 500);

    assert.deepEqual(await response.json(), {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected server error occurred.',
      },
    });
  }
});