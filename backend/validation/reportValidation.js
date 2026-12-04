const CATEGORIES = [
  'Electronics', 'Bags', 'Keys', 'Clothing', 'Books', 'Documents', 'Other',
];

const TEXT_LIMITS = { title: 120, description: 2000, location: 120 };

function isValidCalendarDate(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith('0000-')
  ) {
    return false;
  }

  const parsedDate = new Date(`${value}T00:00:00.000Z`);

  return (
    !Number.isNaN(parsedDate.getTime()) &&
    parsedDate.toISOString().slice(0, 10) === value
  );
}

function validateReportDetails(input, { requireKind = true } = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      errors: { body: 'Report details must be a JSON object.' },
    };
  }

  const errors = {};
  const value = {};

  for (const [field, limit] of Object.entries(TEXT_LIMITS)) {
    const text = input[field];

    if (typeof text !== 'string' || text.trim() === '') {
      errors[field] = `${field} is required and must be text.`;
      continue;
    }

    const trimmed = text.trim();

    if (trimmed.includes('\u0000')) {
      errors[field] = `${field} must not contain null characters.`;
    } else if ([...trimmed].length > limit) {
      errors[field] = `${field} must be ${limit} characters or fewer.`;
    } else {
      value[field] = trimmed;
    }
  }

  if (requireKind) {
    const kind = typeof input.kind === 'string'
      ? input.kind.trim().toLowerCase()
      : '';

    if (!['lost', 'found'].includes(kind)) {
      errors.kind = 'kind must be lost or found.';
    } else {
      value.kind = kind;
    }
  }

  const category = typeof input.category === 'string'
    ? input.category.trim().toLowerCase()
    : '';

  const matchedCategory = CATEGORIES.find(
    (name) => name.toLowerCase() === category
  );

  if (!matchedCategory) {
    errors.category = `category must be one of: ${CATEGORIES.join(', ')}.`;
  } else {
    value.category = matchedCategory;
  }

  const occurredAt = typeof input.occurredAt === 'string'
    ? input.occurredAt.trim()
    : '';

  if (!isValidCalendarDate(occurredAt)) {
    errors.occurredAt =
      'occurredAt must be a valid calendar date in YYYY-MM-DD format.';
  } else {
    value.occurredAt = occurredAt;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  // Return only validated details. Ownership is assigned separately.
  return { ok: true, value };
}

module.exports = { validateReportDetails, isValidCalendarDate };