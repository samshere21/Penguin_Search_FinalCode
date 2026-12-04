const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { createApp } = require('../server');

const id = '11111111-1111-4111-8111-111111111111';
const fields = {
  title: 'Notebook',
  kind: 'found',
  description: 'Blue cover',
  location: 'Maag Library',
  category: 'Books',
  occurredAt: '2026-11-30',
};

async function setup(t, query, connect) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'penguin-photo-'));
  const auth = { async authenticate() { return { user: { id, appRole: 'member' } }; } };

  const server = createApp(undefined, auth, { query, connect }, root).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  await once(server, 'listening');

  const base = 'http://127.0.0.1:' + server.address().port;
  const headers = { Authorization: 'Bearer ' + 'a'.repeat(64) };

  return {
    root,
    get: url => fetch(base + url, { headers }),
    replace: body => fetch(base + '/api/reports/' + id + '/photo', {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    post: body => fetch(base + '/api/reports', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  };
}

async function sample() {
  const bytes = await sharp({
    create: { width: 3, height: 2, channels: 3, background: 'blue' },
  }).png().toBuffer();

  return bytes.toString('base64');
}

test('A PNG report upload saves a JPEG that the protected photo route can serve', async t => {
  let key;

  const api = await setup(t, async (sql, values) => {
    if (values.length === 2) return { rows: [{ object_key: key }] };
    assert.equal(values[0], id);
    key = values[7];
    return { rows: [{ reportId: id, imageId: 'test-image' }] };
  });

  const res = await api.post({ ...fields, ownerId: 'ignored', photoBase64: await sample() });
  assert.equal(res.status, 201);

  const image = await api.get((await res.json()).photoUrl);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');

  const metadata = await sharp(Buffer.from(await image.arrayBuffer())).metadata();
  assert.equal(metadata.format, 'jpeg');
  assert.equal(metadata.width, 3);
});

test('Missing and truncated photos fail before any database write', async t => {
  const api = await setup(t, () => assert.fail('Unexpected query'));

  for (const photoBase64 of ['', '/9j/']) {
    const res = await api.post({ ...fields, photoBase64 });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'INVALID_PHOTO');
  }

  assert.deepEqual(await fs.readdir(api.root), []);
});

test('An inactive account leaves no uploaded image behind', async t => {
  const api = await setup(t, async () => ({ rows: [] }));

  const res = await api.post({ ...fields, photoBase64: await sample() });
  assert.equal(res.status, 403);
  assert.deepEqual(await fs.readdir(path.join(api.root, 'local-v1')), []);
});

test('Photo corrections keep the old file on rollback, remove it on commit, and reject stale retries', async t => {
  const previous = 'local-v1/22222222-2222-4222-8222-222222222222.jpg';
  let revision = 3;
  let stored = previous;
  let failRevision = true;
  const api = await setup(t, () => assert.fail('Expected transaction'), async () => {
    let staged;
    return {
      async query(sql, values) {
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return;
        if (sql.includes('FOR UPDATE')) {
          assert.deepEqual(values, [id, id]);
          return { rows: [{ status: 'active' }] };
        }
        if (sql.startsWith('SELECT m.hidden')) {
          return { rows: [{ revision: String(revision), previous: stored, hidden: true }] };
        }
        if (sql.startsWith('INSERT INTO public.listing_images')) {
          staged = values[1];
          return;
        }
        if (sql.startsWith('UPDATE public.report_moderation')) {
          if (failRevision) throw new Error('Simulated transaction failure');
          return;
        }
        assert.equal(sql, 'COMMIT');
        stored = staged;
        revision += 1;
      },
      release() {},
    };
  });

  const directory = path.join(api.root, 'local-v1');
  await fs.mkdir(directory);
  await fs.writeFile(path.join(api.root, previous), 'original');
  const body = { version: revision, photoBase64: await sample() };

  assert.equal((await api.replace(body)).status, 500);
  assert.deepEqual(await fs.readdir(directory), [path.basename(previous)]);
  assert.equal(await fs.readFile(path.join(api.root, previous), 'utf8'), 'original');

  failRevision = false;
  assert.equal((await api.replace(body)).status, 204);
  assert.notEqual(stored, previous);
  assert.deepEqual(await fs.readdir(directory), [path.basename(stored)]);
  assert.equal((await sharp(path.join(api.root, stored)).metadata()).format, 'jpeg');

  assert.equal((await api.replace(body)).status, 409);
  assert.deepEqual(await fs.readdir(directory), [path.basename(stored)]);
});
