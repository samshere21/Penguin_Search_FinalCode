const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../server');

const claimId = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';
const token = 'b'.repeat(64);

async function start(t, query) {
  const auth = {
    async authenticate(value) {
      return value === token ? { user: { id: actorId } } : null;
    },
  };

  const server = createApp(undefined, auth, { query }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');

  const base = `http://127.0.0.1:${server.address().port}/api/claims`;

  return (path, method = 'GET', signedIn = true) => fetch(base + path, {
    method,
    headers: signedIn ? { Authorization: `Bearer ${token}` } : {},
  });
}

test('Handoff list and confirmation require sign-in', async t => {
  const call = await start(t, () => assert.fail('Unexpected query'));

  assert.equal((await call('/handoffs', 'GET', false)).status, 401);
  assert.equal(
    (await call('/' + claimId + '/confirm-return', 'POST', false)).status,
    401,
  );
});

test('Handoff list uses the signed-in participant', async t => {
  const handoff = { claimId, role: 'finder', claimantConfirmedAt: null };

  const call = await start(t, async (sql, params) => {
    assert.deepEqual(params, [actorId]);
    return { rows: [handoff] };
  });

  const res = await call('/handoffs?userId=someone-else');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { count: 1, handoffs: [handoff] });
});

test('Confirmation uses the claim ID and session identity', async t => {
  const handoff = { claimId, listingStatus: 'active', claimantConfirmedAt: null };

  const call = await start(t, async (sql, params) => {
    assert.deepEqual(params, [claimId, actorId]);
    return { rows: [handoff] };
  });

  const res = await call('/' + claimId + '/confirm-return?actorId=someone-else', 'POST');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { handoff });
});

test('Malformed claim IDs cannot reach the database', async t => {
  const call = await start(t, () => assert.fail('Unexpected query'));
  assert.equal((await call('/bad-id/confirm-return', 'POST')).status, 400);
});

test('Confirmation distinguishes hidden claims and unavailable returns', async t => {
  for (const [code, message, status] of [
    ['42501', 'Only the finder or approved claimant can confirm return.', 404],
    ['P0002', 'Claim not found.', 404],
    ['23514', 'Return confirmation requires an approved claim on a found listing.', 409],
  ]) {
    const call = await start(t, () => {
      throw Object.assign(new Error(message), { code });
    });

    assert.equal((await call('/' + claimId + '/confirm-return', 'POST')).status, status);
  }
});