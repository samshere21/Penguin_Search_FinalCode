const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const defaultApp = require('../server');
const { createApp } = require('../server');

const {
  createLoginService,
} = require('../services/loginService');

async function start(t, app) {
  const server = app.listen(0, '127.0.0.1');

  t.after(
    () => new Promise((resolve) => server.close(resolve)),
  );

  await once(server, 'listening');

  return (path, options = {}) =>
    fetch(
      `http://127.0.0.1:${server.address().port}${path}`,
      {
        ...options,
        signal: AbortSignal.timeout(5000),
      },
    );
}

async function setup(t) {
  // Fixtures only. No real users or database are changed.
  const user = {
    id: 'test-user',
    email: 'test@student.ysu.edu',
    displayName: 'Test Student',
    appRole: 'member',
    passwordHash: 'test-hash',
    emailVerified: true,
    accountStatus: 'active',
  };

  const sessions = new Map();
  const expiresAt = '2099-01-01T00:00:00.000Z';

  const auth = createLoginService(
    {
      async findByEmail(email) {
        return email === user.email ? user : null;
      },
    },
    {
      async createForUser({ tokenHash, sessionRole }) {
        const session = { user: { ...user, appRole: sessionRole }, expiresAt };
        sessions.set(tokenHash, session);
        return session;
      },

      async findByTokenHash(hash) {
        return (
          user.emailVerified &&
          user.accountStatus === 'active'
        )
          ? sessions.get(hash) || null
          : null;
      },

      async revoke(hash) {
        sessions.delete(hash);
      },
    },
    {
      verifyPasswordFn: async (password, hash) =>
        (password === 'valid test password' && hash === 'test-hash') ||
        (password === 'separate admin password' && hash === 'other-test-hash'),
    },
  );

  const report = {
    id: 'report-1',
    title: 'Blue bottle',
  };

  const calls = {
    list: 0,
    detail: 0,
  };

  const repository = {
    async findActiveReports(filters) {
      calls.list += 1;
      calls.filters = filters;
      return [report];
    },

    async findReportById(id) {
      calls.detail += 1;
      return id === report.id ? report : null;
    },
  };

  const request = await start(
    t,
    createApp(repository, auth),
  );

  async function login(
    body = {
      email: user.email,
      password: 'valid test password',
    },
  ) {
    return request('/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  }

  async function signIn() {
    const response = await login();

    assert.equal(response.status, 200);

    const body = await response.json();

    assert.equal(body.user.passwordHash, undefined);

    return {
      headers: {
        Authorization: `Bearer ${body.accessToken}`,
      },
    };
  }

  return {
    request,
    login,
    signIn,
    user,
    sessions,
    auth,
    repository,
    calls,
    report,
  };
}

test('Production app keeps health public and requires sign-in for reports', async (t) => {
  const request = await start(t, defaultApp);

  const health = await request('/health');

  assert.equal(health.status, 200);

  assert.deepEqual(await health.json(), {
    status: 'ok',
    service: 'penguin-search-backend',
  });

  for (const path of [
    '/api/reports',
    '/api/reports/report-1',
    '/api/auth/me',
  ]) {
    const response = await request(path);

    assert.equal(response.status, 401);

    assert.equal(
      (await response.json()).error.code,
      'AUTHENTICATION_REQUIRED',
    );
  }
});

test('Unauthenticated report requests never reach the repository', async (t) => {
  const api = await setup(t);

  for (const path of [
    '/api/reports',
    '/api/reports/report-1',
    '/api/reports?q=a&q=b',
  ]) {
    const response = await api.request(path, {
      headers: {
        Authorization: `Bearer ${'a'.repeat(64)}`,
      },
    });

    assert.equal(response.status, 401);
  }

  assert.equal(api.calls.list, 0);
  assert.equal(api.calls.detail, 0);
});

test('Login enables current-user lookup, filtered search, and report details', async (t) => {
  const api = await setup(t);
  const options = await api.signIn();

  const me = await api.request('/api/auth/me', options);

  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.id, api.user.id);

  const response = await api.request(
    '/api/reports?q=lid&kind=found&category=Other&location=Maag&date=2026-11-20',
    options,
  );

  assert.equal(response.status, 200);

  assert.equal(
    response.headers.get('cache-control'),
    'no-store',
  );

  assert.deepEqual(await response.json(), {
    count: 1,
    reports: [api.report],
  });

  assert.deepEqual(api.calls.filters, {
    query: 'lid',
    kind: 'found',
    category: 'Other',
    location: 'Maag',
    date: '2026-11-20',
  });

  const detail = await api.request(
    '/api/reports/report-1',
    options,
  );

  assert.equal(detail.status, 200);

  assert.deepEqual(await detail.json(), {
    report: api.report,
  });
});

test('Wrong passwords, unverified users, and suspended users cannot log in', async (t) => {
  const api = await setup(t);

  const wrong = await api.login({
    email: api.user.email,
    password: 'wrong password',
  });

  assert.equal(wrong.status, 401);

  api.user.emailVerified = false;
  assert.equal((await api.login()).status, 401);

  api.user.emailVerified = true;
  api.user.accountStatus = 'suspended';
  assert.equal((await api.login()).status, 401);

  assert.equal(api.sessions.size, 0);
});

test('Logout prevents further report access with the same token', async (t) => {
  const api = await setup(t);
  const options = await api.signIn();

  assert.equal(
    (await api.request('/api/reports', options)).status,
    200,
  );

  const logout = await api.request(
    '/api/auth/logout',
    {
      ...options,
      method: 'POST',
    },
  );

  assert.equal(logout.status, 204);
  assert.equal(api.sessions.size, 0);

  assert.equal(
    (await api.request('/api/reports', options)).status,
    401,
  );

  assert.equal(api.calls.list, 1);
});

test('A session rejected after account suspension cannot read reports', async (t) => {
  const api = await setup(t);
  const options = await api.signIn();

  api.user.accountStatus = 'suspended';

  assert.equal(
    (await api.request('/api/reports', options)).status,
    401,
  );

  assert.equal(api.calls.list, 0);
});

test('Authenticated requests retain filter errors and missing-report responses', async (t) => {
  const api = await setup(t);
  const options = await api.signIn();

  const invalid = await api.request(
    '/api/reports?date=2026-02-30',
    options,
  );

  assert.equal(invalid.status, 400);

  assert.equal(
    (await invalid.json()).error.code,
    'INVALID_DATE',
  );

  const missing = await api.request(
    '/api/reports/missing',
    options,
  );

  assert.equal(missing.status, 404);

  assert.equal(
    (await missing.json()).error.code,
    'REPORT_NOT_FOUND',
  );

  assert.equal(api.calls.list, 0);
});

test('Authentication failures stop report access and return a generic error', async (t) => {
  const api = await setup(t);
  const options = await api.signIn();

  api.auth.authenticate = async () => {
    throw new Error('private connection detail');
  };

  const response = await api.request(
    '/api/reports',
    options,
  );

  assert.equal(response.status, 500);

  assert.deepEqual(await response.json(), {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred.',
    },
  });

  assert.equal(api.calls.list, 0);
});

test('Unknown endpoints remain JSON 404 responses', async (t) => {
  const api = await setup(t);

  const response = await api.request(
    '/api/does-not-exist',
  );

  assert.equal(response.status, 404);

  assert.equal(
    (await response.json()).error.code,
    'ROUTE_NOT_FOUND',
  );
});

test('One email signs into separate sessions using the matched password', async t => {
  const api = await setup(t);
  api.user.appRole = 'moderator';
  api.user.administratorPasswordHash = 'other-test-hash';
  const granted = [
    ['valid test password', 'member'],
    ['separate admin password', 'moderator'],
  ];
  const signedIn = [];
  for (const [password, role] of granted) {
    // Just the credential selects the role, even if a caller supplies another.
    const response = await api.login({
      email: api.user.email, password, sessionRole: role === 'member' ? 'moderator' : 'member',
    });
    assert.equal(response.status, 200);
    const { user, accessToken } = await response.json();
    assert.deepEqual(user, {
      id: api.user.id, email: api.user.email, displayName: api.user.displayName, appRole: role,
    });
    signedIn.push({ headers: { Authorization: 'Bearer ' + accessToken } });
  }
  assert.notDeepEqual(signedIn[0], signedIn[1]);
  for (const [index, session] of signedIn.entries()) {
    const me = await api.request('/api/auth/me', session);
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.appRole, granted[index][1]);
  }
  assert.equal((await api.request('/api/admin/reports', signedIn[0])).status, 403);
  assert.equal((await api.request('/api/auth/logout', { ...signedIn[1], method: 'POST' })).status, 204);
  assert.equal((await api.request('/api/auth/me', signedIn[0])).status, 200);
  assert.equal((await api.request('/api/auth/me', signedIn[1])).status, 401);
});
