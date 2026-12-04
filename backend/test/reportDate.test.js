const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const app = require('../test-support/reportApp');

let server;
let baseUrl;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server?.listening) {
    await new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
});

async function expectReports(queryString, expectedIds) {
  const response = await fetch(
    `${baseUrl}/api/reports${queryString}`,
    { signal: AbortSignal.timeout(5000) }
  );

  assert.equal(response.status, 200);
  const body = await response.json();

  assert.equal(body.count, expectedIds.length);
  assert.deepEqual(
    body.reports.map((report) => report.id).sort(),
    [...expectedIds].sort()
  );
}

async function expectInvalidDate(queryString) {
  const response = await fetch(
    `${baseUrl}/api/reports${queryString}`,
    { signal: AbortSignal.timeout(5000) }
  );

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: {
      code: 'INVALID_DATE',
      message: 'date must be a valid calendar date in YYYY-MM-DD format, or left empty.',
    },
  });
}

test('Date matches the item date and ignores surrounding spaces', async () => {
  await expectReports('?date=%202026-11-19%20', ['sample-2']);
});

test('Date works together with all other filters', async () => {
  await expectReports(
    '?date=2026-11-20&q=bottle&kind=found&category=Other&location=library',
    ['sample-1']
  );
});

test('A report must match both date and kind', async () => {
  await expectReports('?date=2026-11-20&kind=lost', []);
});

test('Blank date does not restrict results', async () => {
  await expectReports('?date=%20%20', ['sample-1', 'sample-2']);
});

test('A valid leap day with no reports returns an empty list', async () => {
  await expectReports('?date=2024-02-29', []);
});

test('Incorrect date formats return HTTP 400', async () => {
  for (const value of [
    '11/19/2026',
    '2026-1-9',
    '2026-11-19T12:00:00Z',
  ]) {
    await expectInvalidDate(`?date=${encodeURIComponent(value)}`);
  }
});

test('Impossible calendar dates return HTTP 400', async () => {
  for (const value of [
    '2026-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-00-10',
    '2026-11-00',
    '0000-01-01',
  ]) {
    await expectInvalidDate(`?date=${encodeURIComponent(value)}`);
  }
});

test('Repeated date parameters return HTTP 400', async () => {
  await expectInvalidDate('?date=2026-11-19&date=2026-11-20');
});