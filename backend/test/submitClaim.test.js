const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../server');

const reportId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const token = 'c'.repeat(64);

const claim = {
  id: 'test-claim',
  reportId,
  status: 'pending',
  createdAt: '2026-12-01T12:00:00Z',
};

async function setup(t, query) {
  const auth = {
    async authenticate(value) {
      return value === token ? { user: { id: userId } } : null;
    },
  };

  const server = createApp(undefined, auth, { query }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');

  const url = `http://127.0.0.1:${server.address().port}/api/claims`;

  return (body, signedIn = true) => {
    const headers = { 'Content-Type': 'application/json' };
    if (signedIn) headers.Authorization = `Bearer ${token}`;
    return fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  };
}

test('Claim uses the session identity and returns a pending receipt', async t => {
  const post = await setup(t, async (sql, params) => {
    assert.deepEqual(params, [reportId, userId, 'Green sticker inside the cover']);
    return { rows: [claim] };
  });

  const response = await post({
    reportId,
    evidence: ' Green sticker inside the cover ',
    claimantId: 'other',
    status: 'approved',
  });

  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { claim });
});

test('Missing session and invalid claim details cannot write a claim', async t => {
  const post = await setup(t, () => assert.fail('Unexpected write'));

  assert.equal((await post({ reportId, evidence: 'Sticker' }, false)).status, 401);

  for (const evidence of [' ', 'x'.repeat(2001), 'A\0B']) {
    assert.equal((await post({ reportId, evidence })).status, 400);
  }

  assert.equal((await post({ reportId: 'unknown', evidence: 'Sticker' })).status, 400);
});

test('Duplicate, ineligible, and missing listings return distinct claim errors', async t => {
  const cases = [
    ['23505', 'claims_one_per_user_listing', 409, 'ALREADY_CLAIMED'],
    ['23514', undefined, 409, 'REPORT_NOT_CLAIMABLE'],
    ['23503', undefined, 404, 'REPORT_NOT_FOUND'],
  ];

  for (const [code, constraint, status, expected] of cases) {
    const post = await setup(t, () => {
      throw Object.assign(new Error(), { code, constraint });
    });

    const response = await post({ reportId, evidence: 'Sticker' });

    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, expected);
  }
});

test('An account suspended before the write cannot submit a claim', async t => {
  const post = await setup(t, async () => ({ rows: [] }));
  const response = await post({ reportId, evidence: 'Sticker' });

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, 'ACCOUNT_INACTIVE');
});