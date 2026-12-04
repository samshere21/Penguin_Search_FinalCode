const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../server');

const id = '11111111-1111-4111-8111-111111111111';
const owner = '22222222-2222-4222-8222-222222222222';
const token = 'b'.repeat(64);

async function start(t, query) {
  const auth = {
    async authenticate(value) {
      return value === token ? { user: { id: owner } } : null;
    },
  };

  const server = createApp(undefined, auth, { query }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');

  const base = `http://127.0.0.1:${server.address().port}/api/claims`;

  return (path, body, signedIn = true) => {
    const headers = { 'Content-Type': 'application/json' };
    if (signedIn) headers.Authorization = `Bearer ${token}`;

    return fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: JSON.stringify(body),
    });
  };
}

test('Both review endpoints require sign-in', async t => {
  const call = await start(t, () => assert.fail('Unexpected query'));

  assert.equal((await call('/received', undefined, false)).status, 401);
  assert.equal(
    (await call('/' + id + '/review', { decision: 'approved' }, false)).status,
    401,
  );
});

test('The inbox uses the session owner and returns evidence', async t => {
  const row = { id, evidence: 'Small red sticker', status: 'pending' };

  const call = await start(t, async (sql, params) => {
    assert.deepEqual(params, [owner]);
    return { rows: [row] };
  });

  const res = await call('/received?ownerId=someone-else');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { count: 1, claims: [row] });
});

test('Both decisions use the reviewer from the session', async t => {
  const call = await start(t, async (sql, [claimId, reviewer, decision]) => {
    assert.equal(claimId, id);
    assert.equal(reviewer, owner);
    return { rows: [{ id, status: decision }] };
  });

  for (const decision of ['approved', 'rejected']) {
    const res = await call('/' + id + '/review', {
      decision,
      reviewerId: 'someone-else',
    });

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { claim: { id, status: decision } });
  }
});

test('Invalid input is rejected before database access', async t => {
  const call = await start(t, () => assert.fail('Unexpected query'));

  assert.equal((await call('/bad-id/review', { decision: 'approved' })).status, 400);
  assert.equal((await call('/' + id + '/review', { decision: 'maybe' })).status, 400);
});

test('An inaccessible claim is hidden and a repeat decision returns a conflict', async t => {
  const cases = [
    ['42501', 'Only the listing creator can review this claim.', 404],
    ['P0001', 'Claim not found.', 404],
    ['P0001', 'Only pending claims can be reviewed.', 409],
  ];

  for (const [code, message, expected] of cases) {
    const call = await start(t, () => {
      throw Object.assign(new Error(message), { code });
    });

    const res = await call('/' + id + '/review', { decision: 'approved' });
    assert.equal(res.status, expected);
  }
});