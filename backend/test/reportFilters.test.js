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

test('Lost filter returns only the lost report', async () => {
  await expectReports('?kind=lost', ['sample-2']);
});

test('Found filter ignores capitalization and surrounding spaces', async () => {
  await expectReports('?kind=%20FOUND%20', ['sample-1']);
});

test('Search and kind must both match the report', async () => {
  await expectReports('?q=headphones&kind=found', []);
});

test('An unsupported kind is rejected with HTTP 400', async () => {
  const response = await fetch(
    `${baseUrl}/api/reports?kind=other`,
    { signal: AbortSignal.timeout(5000) }
  );

  assert.equal(response.status, 400);

  const body = await response.json();

  assert.deepEqual(body.error, {
    code: 'INVALID_KIND',
    message: 'kind must be lost or found, or left empty.',
  });
});

test('Repeated kind parameters are rejected with HTTP 400', async () => {
  const response = await fetch(
    `${baseUrl}/api/reports?kind=lost&kind=found`,
    { signal: AbortSignal.timeout(5000) }
  );

  assert.equal(response.status, 400);

  const body = await response.json();

  assert.deepEqual(body.error, {
    code: 'INVALID_KIND',
    message: 'kind must be lost or found, or left empty.',
  });
});