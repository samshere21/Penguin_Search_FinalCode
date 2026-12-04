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

test('Lists both reports when no search is supplied', async () => {
  await expectReports('', ['sample-1', 'sample-2']);
});

test('Search ignores capitalization and surrounding spaces', async () => {
  await expectReports('?q=%20HEADPHONES%20', ['sample-2']);
});

test('Search matches words in the description', async () => {
  await expectReports('?q=lid', ['sample-1']);
});

test('Whitespace-only search returns both reports', async () => {
  await expectReports('?q=%20%20', ['sample-1', 'sample-2']);
});

test('An unmatched keyword returns no reports', async () => {
  await expectReports('?q=calculator', []);
});

test('Repeated q parameters are rejected with HTTP 400', async () => {
  const response = await fetch(
    `${baseUrl}/api/reports?q=bottle&q=headphones`,
    { signal: AbortSignal.timeout(5000) }
  );

  assert.equal(response.status, 400);

  const body = await response.json();

  assert.deepEqual(body.error, {
    code: 'INVALID_QUERY',
    message: 'q must be a single text value.',
  });
});

test('Returns the requested report by ID', async () => {
  const response = await fetch(
    `${baseUrl}/api/reports/sample-1`,
    { signal: AbortSignal.timeout(5000) }
  );

  assert.equal(response.status, 200);

  const body = await response.json();

  assert.equal(body.report.id, 'sample-1');
  assert.equal(body.report.title, 'Blue water bottle');
  assert.equal(body.report.ownerId, 'demo-student');
  assert.equal(body.report.kind, 'found');
});

test('Returns HTTP 404 when the report does not exist', async () => {
  const response = await fetch(
    `${baseUrl}/api/reports/does-not-exist`,
    { signal: AbortSignal.timeout(5000) }
  );

  assert.equal(response.status, 404);

  const body = await response.json();

  assert.deepEqual(body, {
    error: {
      code: 'REPORT_NOT_FOUND',
      message: 'Report not found.',
    },
  });
});