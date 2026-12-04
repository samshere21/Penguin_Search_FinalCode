const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateReportDetails } = require('../validation/reportValidation');

function validReport(changes = {}) {
  return {
    title: 'Blue backpack',
    description: 'Blue backpack with a black zipper.',
    location: 'Maag Library',
    category: 'Bags',
    kind: 'lost',
    occurredAt: '2026-11-20',
    ...changes,
  };
}

const categoryError =
  'category must be one of: Electronics, Bags, Keys, Clothing, Books, Documents, Other.';

const dateError =
  'occurredAt must be a valid calendar date in YYYY-MM-DD format.';

test('Valid report details are normalized without changing the input', () => {
  const input = validReport({
    title: '  Blue backpack  ',
    description: '  Blue backpack with a black zipper.  ',
    location: '  Maag Library  ',
    category: '  BAGS  ',
    kind: '  LOST  ',
    occurredAt: '  2026-11-20  ',
  });

  const original = { ...input };

  assert.deepEqual(validateReportDetails(input), {
    ok: true,
    value: validReport(),
  });

  assert.deepEqual(input, original);
});

test('Rejects input that is not a report object', () => {
  for (const input of [undefined, null, [], 'report', 42, false]) {
    assert.deepEqual(validateReportDetails(input), {
      ok: false,
      errors: { body: 'Report details must be a JSON object.' },
    });
  }
});

test('Rejects missing, blank, and nontext required fields', () => {
  const messages = {
    title: 'title is required and must be text.',
    description: 'description is required and must be text.',
    location: 'location is required and must be text.',
    kind: 'kind must be lost or found.',
    category: categoryError,
    occurredAt: dateError,
  };

  for (const [field, message] of Object.entries(messages)) {
    for (const input of [undefined, null, '', '   ', 123, []]) {
      assert.deepEqual(
        validateReportDetails(validReport({ [field]: input })),
        { ok: false, errors: { [field]: message } }
      );
    }
  }
});

test('Accepts text length boundaries and rejects one character over', () => {
  const boundaries = [
    ['title', '🎒', 120],
    ['description', 'x', 2000],
    ['location', 'x', 120],
  ];

  for (const [field, character, limit] of boundaries) {
    const accepted = validReport({
      [field]: character.repeat(limit),
    });

    assert.deepEqual(validateReportDetails(accepted), {
      ok: true,
      value: accepted,
    });

    const rejected = validReport({
      [field]: character.repeat(limit + 1),
    });

    assert.deepEqual(validateReportDetails(rejected), {
      ok: false,
      errors: {
        [field]: `${field} must be ${limit} characters or fewer.`,
      },
    });
  }
});

test('Accepts supported kinds and categories and rejects unsupported ones', () => {
  const categories = [
    'Electronics', 'Bags', 'Keys', 'Clothing', 'Books', 'Documents', 'Other',
  ];

  for (const kind of ['lost', 'found']) {
    for (const category of categories) {
      const input = validReport({ kind, category });

      assert.deepEqual(validateReportDetails(input), {
        ok: true,
        value: input,
      });
    }
  }

  assert.deepEqual(
    validateReportDetails(validReport({
      kind: 'missing',
      category: 'All',
    })),
    {
      ok: false,
      errors: {
        kind: 'kind must be lost or found.',
        category: categoryError,
      },
    }
  );
});

test('Accepts a leap day and rejects impossible or incorrectly formatted dates', () => {
  const leapDay = validReport({ occurredAt: '2024-02-29' });

  assert.deepEqual(validateReportDetails(leapDay), {
    ok: true,
    value: leapDay,
  });

  for (const occurredAt of [
    '2026-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-11-00',
    '0000-01-01',
    '11/20/2026',
    '2026-1-2',
    '2026-11-20T14:00:00.000Z',
  ]) {
    assert.deepEqual(
      validateReportDetails(validReport({ occurredAt })),
      {
        ok: false,
        errors: { occurredAt: dateError },
      }
    );
  }
});

test('Does not copy IDs, ownership, or status from submitted details', () => {
  const input = validReport({
    id: 'client-chosen-id',
    ownerId: 'someone-else',
    status: 'resolved',
    createdAt: '2020-01-01',
    returnedAt: '2020-01-02',
  });

  assert.deepEqual(validateReportDetails(input), {
    ok: true,
    value: validReport(),
  });
});

test('Rejects null characters in stored text fields', () => {
  for (const field of ['title', 'description', 'location']) {
    assert.deepEqual(
      validateReportDetails(validReport({
        [field]: 'Blue\u0000item',
      })),
      {
        ok: false,
        errors: {
          [field]: `${field} must not contain null characters.`,
        },
      }
    );
  }
});