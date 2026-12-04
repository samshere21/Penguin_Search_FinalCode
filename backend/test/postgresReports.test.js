const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const { createApp } = require('../test-support/reportApp');

const {
  createPostgresReportRepository,
  mapListing,
} = require('../repositories/postgresReportRepository');

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';

const row = {
  id: ID,
  creator_id: '22222222-2222-4222-8222-222222222222',
  title: 'Blue bottle',
  description: 'Bottle with a black lid',
  location_label: 'Maag Library',
  category: 'Other',
  type: 'found',
  item_date: '2026-11-20',
  created_at: new Date('2026-11-21T15:00:00.000Z'),
  resolved_at: null,
};

async function withApi(database, run) {
  const repository = createPostgresReportRepository(database);
  const server = createApp(repository).listen(0, '127.0.0.1');

  try {
    await once(server, 'listening');
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
}

function request(url) {
  return fetch(url, {
    signal: AbortSignal.timeout(5000),
  });
}

test('PostgreSQL rows map to API fields with calendar dates and nullable details', () => {
  assert.deepEqual(mapListing(row), {
    id: ID,
    ownerId: row.creator_id,
    title: 'Blue bottle',
    description: 'Bottle with a black lid',
    location: 'Maag Library',
    category: 'Other',
    kind: 'found',
    occurredAt: '2026-11-20',
    createdAt: '2026-11-21T15:00:00.000Z',
    photoUrl: null,
    returnedAt: null,
  });

  const optional = mapListing({
    ...row,
    location_label: null,
    item_date: null,
  });

  assert.equal(optional.location, null);
  assert.equal(optional.occurredAt, null);
});

test('All five filters are normalized and passed as SQL parameters', async () => {
  const repository = createPostgresReportRepository({
    async query(sql, values) {
      assert.deepEqual(values, [
        'lid',
        'found',
        'other',
        'maag',
        '2026-11-20',
      ]);

      return { rows: [row] };
    },
  });

  const result = await repository.findActiveReports({
    query: ' LID ',
    kind: ' FOUND ',
    category: ' OTHER ',
    location: ' MAAG ',
    date: ' 2026-11-20 ',
  });

  assert.deepEqual(result, [mapListing(row)]);
});

test('Empty filters use an unrestricted date and return an empty result correctly', async () => {
  const repository = createPostgresReportRepository({
    async query(sql, values) {
      assert.deepEqual(values, ['', '', '', '', null]);
      return { rows: [] };
    },
  });

  assert.deepEqual(await repository.findActiveReports(), []);

  assert.deepEqual(
    await repository.findActiveReports({
      query: ' ',
      kind: ' ',
      category: ' ',
      location: ' ',
      date: ' ',
    }),
    [],
  );
});

test('Invalid filter values are rejected before querying PostgreSQL', async () => {
  const repository = createPostgresReportRepository({
    query() {
      assert.fail('Unexpected database query.');
    },
  });

  for (const input of [
    null,
    [],
    'bottle',
    { query: ['bottle'] },
    { category: 12 },
    { location: null },
    { kind: 'unknown' },
    { date: '2026-02-30' },
  ]) {
    await assert.rejects(
      repository.findActiveReports(input),
      TypeError,
    );
  }
});

test('SQL-like search text remains a parameter rather than SQL code', async () => {
  const input = "%' OR 1=1 --";

  const repository = createPostgresReportRepository({
    async query(sql, values) {
      assert.equal(sql.includes(input), false);

      assert.deepEqual(values, [
        input.toLowerCase(),
        '',
        '',
        '',
        null,
      ]);

      return { rows: [] };
    },
  });

  assert.deepEqual(
    await repository.findActiveReports({ query: input }),
    [],
  );
});

test('UUID detail lookup maps a matching row and returns null for a missing row', async () => {
  const repository = createPostgresReportRepository({
    async query(sql, values) {
      assert.equal(values.length, 2);
      assert.equal(values[1], null);
      assert.ok([ID, OTHER_ID].includes(values[0]));

      return {
        rows: values[0] === ID ? [row] : [],
      };
    },
  });

  assert.deepEqual(
    await repository.findReportById(ID),
    mapListing(row),
  );

  assert.equal(
    await repository.findReportById(OTHER_ID),
    null,
  );
});

test('Malformed report IDs do not reach PostgreSQL', async () => {
  const repository = createPostgresReportRepository({
    query() {
      assert.fail('Unexpected database query.');
    },
  });

  for (const id of [
    undefined,
    null,
    42,
    {},
    'sample-1',
    ID + '\n',
  ]) {
    assert.equal(await repository.findReportById(id), null);
  }
});

test('HTTP report search passes all filters through the PostgreSQL adapter', async () => {
  await withApi(
    {
      async query(sql, values) {
        assert.deepEqual(values, [
          'lid',
          'found',
          'other',
          'maag',
          '2026-11-20',
        ]);

        return { rows: [row] };
      },
    },
    async (baseUrl) => {
      const response = await request(
        baseUrl +
          '/api/reports?q=LID&kind=found&category=Other&location=Maag&date=2026-11-20',
      );

      assert.equal(response.status, 200);

      assert.deepEqual(await response.json(), {
        count: 1,
        reports: [mapListing(row)],
      });
    },
  );
});

test('Invalid HTTP filters and unknown routes return JSON without querying PostgreSQL', async () => {
  await withApi(
    {
      query() {
        assert.fail('Unexpected database query.');
      },
    },
    async (baseUrl) => {
      const cases = [
        ['q=a&q=b', 'INVALID_QUERY'],
        ['kind=lost&kind=found', 'INVALID_KIND'],
        ['category=Keys&category=Other', 'INVALID_CATEGORY'],
        ['location=A&location=B', 'INVALID_LOCATION'],
        ['date=2026-02-30', 'INVALID_DATE'],
        ['date=2026-11-20&date=2026-11-21', 'INVALID_DATE'],
      ];

      for (const [query, code] of cases) {
        const response = await request(
          baseUrl + '/api/reports?' + query,
        );

        assert.equal(response.status, 400);
        assert.equal((await response.json()).error.code, code);
      }

      const response = await request(baseUrl + '/api/missing');

      assert.equal(response.status, 404);
      assert.equal(
        (await response.json()).error.code,
        'ROUTE_NOT_FOUND',
      );
    },
  );
});

test('Database failures propagate and become generic HTTP errors', async () => {
  const failure = new Error('PRIVATE SQL AND CONNECTION DETAILS');

  const database = {
    async query() {
      throw failure;
    },
  };

  const repository = createPostgresReportRepository(database);

  await assert.rejects(
    repository.findActiveReports(),
    error => error === failure,
  );

  await withApi(database, async (baseUrl) => {
    for (const path of [
      '/api/reports',
      '/api/reports/' + ID,
    ]) {
      const response = await request(baseUrl + path);

      assert.equal(response.status, 500);

      assert.deepEqual(await response.json(), {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected server error occurred.',
        },
      });
    }
  });
});