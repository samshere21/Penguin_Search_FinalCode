const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const app = require('../test-support/reportApp');
const { errorHandler } = require('../middleware/errorHandlers');

async function startServer(t, application) {
  const server = application.listen(0, '127.0.0.1');

  t.after(async () => {
    if (!server.listening) return;

    await new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });

  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

test('Unknown API routes return a JSON 404', async (t) => {
  const baseUrl = await startServer(t, app);

  const response = await fetch(`${baseUrl}/api/does-not-exist`, {
    signal: AbortSignal.timeout(5000),
  });

  assert.equal(response.status, 404);
  assert.match(response.headers.get('content-type'), /application\/json/);

  assert.deepEqual(await response.json(), {
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: 'API route not found.',
    },
  });
});

test('Malformed report URLs return a JSON 400', async (t) => {
  const baseUrl = await startServer(t, app);

  const response = await fetch(`${baseUrl}/api/reports/%E0%A4%A`, {
    signal: AbortSignal.timeout(5000),
  });

  assert.equal(response.status, 400);

  assert.deepEqual(await response.json(), {
    error: {
      code: 'INVALID_REQUEST',
      message: 'The request could not be processed.',
    },
  });
});

test('Async failures return a JSON 500 without internal details', async (t) => {
  // These routes exist only in this test application.
  const testApp = express();

  testApp.get('/fail', async () => {
    throw new Error('Simulated failure containing private internal details.');
  });

  testApp.get('/alive', (req, res) => res.json({ status: 'ok' }));
  testApp.use(errorHandler);

  const baseUrl = await startServer(t, testApp);

  const response = await fetch(`${baseUrl}/fail`, {
    signal: AbortSignal.timeout(5000),
  });

  assert.equal(response.status, 500);

  assert.deepEqual(await response.json(), {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred.',
    },
  });

  const nextResponse = await fetch(`${baseUrl}/alive`, {
    signal: AbortSignal.timeout(5000),
  });

  assert.equal(nextResponse.status, 200);
  assert.deepEqual(await nextResponse.json(), { status: 'ok' });
});