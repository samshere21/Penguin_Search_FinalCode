const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../server');
const { createPostgresReportRepository } = require('../repositories/postgresReportRepository');

const ownerId = '11111111-1111-4111-8111-111111111111';
const token = 'a'.repeat(64);

async function setup(t) {
  const calls = [];

  const repository = createPostgresReportRepository({
    async query(sql, params) {
      calls.push(params);
      return { rows: [] };
    },
  });

  const auth = {
    async authenticate(value) {
      return value === token ? { user: { id: ownerId } } : null;
    },
  };

  const server = createApp(repository, auth).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');

  const url = `http://127.0.0.1:${server.address().port}/api/me/reports`;

  function get(query = '', signedIn = true) {
    const headers = signedIn ? { Authorization: `Bearer ${token}` } : {};
    return fetch(url + query, { headers });
  }

  return { get, calls };
}

test('My Reports requires a session before reading storage', async t => {
  const { get, calls } = await setup(t);
  assert.equal((await get('', false)).status, 401);
  assert.deepEqual(calls, []);
});

test('My Reports uses the signed-in owner and defaults to active', async t => {
  const { get, calls } = await setup(t);
  const response = await get('?ownerId=someone-else');

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { count: 0, reports: [] });
  assert.deepEqual(calls, [[ownerId, 'active']]);
});

test('History selects resolved listings for the signed-in owner', async t => {
  const { get, calls } = await setup(t);
  assert.equal((await get('?view=history')).status, 200);
  assert.deepEqual(calls, [[ownerId, 'resolved']]);
});

test('Invalid and repeated views return 400 before querying storage', async t => {
  const { get, calls } = await setup(t);

  for (const query of ['?view=deleted', '?view=active&view=history']) {
    const response = await get(query);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_VIEW');
  }

  assert.deepEqual(calls, []);
});