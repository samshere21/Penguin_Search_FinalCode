const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../server');

const token = 'b'.repeat(64);
const createdAt = '2026-12-01T13:15:22.111229Z';
const firstRows = Array.from({ length: 26 }, (_, index) => ({
  id: '76543210-4321-4321-8321-' + String(26 - index).padStart(12, '0'),
  type: 'found', title: 'Report ' + index, status: 'active', createdAt,
}));

async function setup(t) {
  const state = { appRole: 'moderator', rows: [], reads: [] };
  const auth = {
    async authenticate(value) {
      return value === token ? { user: { appRole: state.appRole } } : null;
    },
  };
  const db = {
    async query(sql, params) {
      state.reads.push(params);
      return { rows: state.rows };
    },
  };
  const server = createApp(undefined, auth, db).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  state.page = (query = '', signedIn = true) => fetch(
    'http://127.0.0.1:' + server.address().port + '/api/admin/reports' + query,
    { headers: signedIn ? { Authorization: 'Bearer ' + token } : {} },
  );
  return state;
}

test('Only the current administrator role can read reports with an active session', async t => {
  const api = await setup(t);
  assert.equal((await api.page('', false)).status, 401);
  api.appRole = 'member';
  assert.equal((await api.page()).status, 403);
  assert.equal(api.reads.length, 0);
  api.appRole = 'moderator';
  const response = await api.page();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { reports: [], nextCursor: null });
  api.appRole = 'member';
  assert.equal((await api.page()).status, 403);
  assert.equal(api.reads.length, 1);
});

test('Admin pages preserve the full timestamp and unique ID at the boundary', async t => {
  const api = await setup(t);
  api.rows = firstRows;
  const first = await (await api.page()).json();
  assert.deepEqual(first.reports, firstRows.slice(0, 25));
  assert.deepEqual(api.reads[0], [null, null, 26]);

  api.rows = firstRows.slice(25);
  const next = await (await api.page('?cursor=' + encodeURIComponent(first.nextCursor))).json();
  assert.deepEqual(next, { reports: api.rows, nextCursor: null });
  assert.deepEqual(api.reads[1], [createdAt, firstRows[24].id, 26]);
});

test('A full final page has no next cursor', async t => {
  const api = await setup(t);
  api.rows = firstRows.slice(0, 25);
  assert.deepEqual(await (await api.page()).json(), { reports: api.rows, nextCursor: null });
});

test('Invalid, noncalendar, and repeated cursors are rejected before report reads', async t => {
  const api = await setup(t);
  const suffix = '~' + firstRows[0].id;
  for (const query of ['?cursor=', '?cursor=incorrect', '?cursor=' + createdAt + suffix + '&cursor=second',
    '?cursor=2026-02-30T13:15:22.111229Z' + suffix, '?cursor=0000-01-01T13:15:22.111229Z' + suffix]) {
    assert.equal((await api.page(query)).status, 400);
  }
  assert.equal(api.reads.length, 0);
});
