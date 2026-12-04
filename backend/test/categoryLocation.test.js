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

test('Category ignores case and surrounding spaces', async () => {
  await expectReports('?category=%20ELECTRONICS%20', ['sample-2']);
});

test('Location matches part of a name, ignoring case and spaces', async () => {
  await expectReports('?location=%20LiBrArY%20', ['sample-1']);
});

test('Search, kind, category, and location work together', async () => {
  await expectReports(
    '?q=bottle&kind=found&category=Other&location=library',
    ['sample-1']
  );
});

test('Conflicting filters return no reports', async () => {
  await expectReports('?kind=lost&location=library', []);
});

test('Category requires the full category name', async () => {
  await expectReports('?category=Elect', []);
});

test('Blank category and location do not restrict results', async () => {
  await expectReports(
    '?category=%20%20&location=%20%20',
    ['sample-1', 'sample-2']
  );
});

test('Repeated category parameters return HTTP 400', async () => {
  const response = await fetch(
    `${baseUrl}/api/reports?category=Other&category=Electronics`,
    { signal: AbortSignal.timeout(5000) }
  );

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: {
      code: 'INVALID_CATEGORY',
      message: 'category must be a single text value.',
    },
  });
});

test('Repeated location parameters return HTTP 400', async () => {
  const response = await fetch(
    `${baseUrl}/api/reports?location=Library&location=Student`,
    { signal: AbortSignal.timeout(5000) }
  );

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: {
      code: 'INVALID_LOCATION',
      message: 'location must be a single text value.',
    },
  });
});