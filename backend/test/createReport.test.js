const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  createReportRepository,
} = require('../repositories/reportRepository');

const {
  createReportService,
} = require('../services/reportService');

const TEST_TIME = '2026-11-30T15:00:00.000Z';

function validDetails(changes = {}) {
  return {
    title: 'Red YSU Hoodie',
    description: 'Red hoodie with a YSU logo.',
    location: 'Maag Library',
    category: 'Clothing',
    kind: 'lost',
    occurredAt: '2026-11-20',
    ...changes,
  };
}

function setup() {
  let nextId = 0;

  const repository = createReportRepository({
    seed: false,
    createId: () => `report-${++nextId}`,
    now: () => new Date(TEST_TIME),
  });

  return {
    repository,
    service: createReportService(repository),
  };
}

function expectedReport() {
  return {
    id: 'report-1',
    ownerId: 'test-user-1',
    ...validDetails(),
    occurredAt: '2026-11-20T00:00:00.000Z',
    createdAt: TEST_TIME,
    photoUrl: null,
    returnedAt: null,
  };
}

test('Creates valid report details and retrieves them by ID and search', async () => {
  const { repository, service } = setup();

  const result = await service.createReport(
    validDetails({
      title: '  Red YSU Hoodie  ',
      category: ' clothing ',
    }),
    'test-user-1'
  );

  assert.deepEqual(result, {
    ok: true,
    report: expectedReport(),
  });

  assert.deepEqual(
    await repository.findReportById('report-1'),
    expectedReport()
  );

  assert.deepEqual(
    await repository.findActiveReports({
      query: 'hoodie',
      date: '2026-11-20',
    }),
    [expectedReport()]
  );
});

test('Invalid details are rejected without storing a report', async () => {
  const { repository, service } = setup();

  const result = await service.createReport(
    validDetails({ title: '   ' }),
    'test-user-1'
  );

  assert.deepEqual(result, {
    ok: false,
    status: 400,
    error: {
      code: 'INVALID_REPORT',
      message: 'Check the report details.',
      fields: {
        title: 'title is required and must be text.',
      },
    },
  });

  assert.deepEqual(await repository.findActiveReports(), []);
});

test('Missing user identity prevents report creation', async () => {
  const { repository, service } = setup();

  for (const userId of [undefined, null, '', '   ', 42]) {
    assert.deepEqual(
      await service.createReport(validDetails(), userId),
      {
        ok: false,
        status: 401,
        error: {
          code: 'AUTHENTICATION_REQUIRED',
          message: 'Sign-in is required to create a report.',
        },
      }
    );
  }

  assert.deepEqual(await repository.findActiveReports(), []);
});

test('Submitted ownership, IDs, and return status cannot override server values', async () => {
  const { service } = setup();

  const result = await service.createReport(
    validDetails({
      ownerId: 'another-user',
      id: 'client-chosen-id',
      status: 'resolved',
      createdAt: '2020-01-01T00:00:00.000Z',
      returnedAt: '2020-01-02T00:00:00.000Z',
    }),
    'test-user-1'
  );

  assert.deepEqual(result, {
    ok: true,
    report: expectedReport(),
  });
});

test('Changing returned objects does not modify stored reports', async () => {
  const { repository, service } = setup();

  const result = await service.createReport(
    validDetails(),
    'test-user-1'
  );

  result.report.title = 'Changed outside the repository';

  const fetched = await repository.findReportById('report-1');
  assert.deepEqual(fetched, expectedReport());

  fetched.ownerId = 'someone-else';

  const matches = await repository.findActiveReports();
  assert.deepEqual(matches, [expectedReport()]);

  matches[0].returnedAt = TEST_TIME;

  assert.deepEqual(
    await repository.findReportById('report-1'),
    expectedReport()
  );
});

test('Separate repositories stay isolated and new reports have separate IDs', async () => {
  const first = setup();
  const second = setup();

  await first.service.createReport(
    validDetails(),
    'test-user-1'
  );

  await first.service.createReport(
    validDetails({
      title: 'Blue jacket',
      kind: 'found',
    }),
    'test-user-2'
  );

  const reports = await first.repository.findActiveReports();

  assert.deepEqual(
    reports.map((report) => report.id),
    ['report-2', 'report-1']
  );

  assert.equal(reports[0].kind, 'found');

  assert.deepEqual(
    await second.repository.findActiveReports(),
    []
  );
});

test('Storage failures propagate instead of reporting a false success', async () => {
  const failure = new Error('Simulated storage failure');

  const service = createReportService({
    async createReport() {
      throw failure;
    },
  });

  await assert.rejects(
    service.createReport(validDetails(), 'test-user-1'),
    (error) => error === failure
  );
});

test('A duplicate generated ID is rejected without changing the stored report', async () => {
  const repository = createReportRepository({
    seed: false,
    createId: () => 'fixed-id',
    now: () => new Date(TEST_TIME),
  });

  const service = createReportService(repository);

  const first = await service.createReport(
    validDetails(),
    'test-user-1'
  );

  await assert.rejects(
    service.createReport(
      validDetails({ title: 'Different item' }),
      'test-user-2'
    ),
    {
      message: 'A report with this ID already exists.',
    }
  );

  assert.deepEqual(
    await repository.findActiveReports(),
    [first.report]
  );
});