const { randomUUID } = require('node:crypto');

// Temporary sample data for local development.
const SAMPLE_REPORTS = [
  {
    id: 'sample-1',
    ownerId: 'demo-student',
    title: 'Blue water bottle',
    description: 'Sample listing: blue bottle with a black lid.',
    location: 'Library, second floor',
    category: 'Other',
    kind: 'found',
    occurredAt: '2026-11-20T14:00:00.000Z',
    createdAt: '2026-11-20T15:00:00.000Z',
    photoUrl: null,
    returnedAt: null,
  },
  {
    id: 'sample-2',
    ownerId: 'another-demo-student',
    title: 'Black headphones',
    description: 'Sample listing: over-ear headphones in a soft case.',
    location: 'Student center',
    category: 'Electronics',
    kind: 'lost',
    occurredAt: '2026-11-19T12:00:00.000Z',
    createdAt: '2026-11-20T13:00:00.000Z',
    photoUrl: null,
    returnedAt: null,
  },
];

function createReportRepository({
  seed = true,
  createId = randomUUID,
  now = () => new Date(),
} = {}) {
  const reports = seed
    ? SAMPLE_REPORTS.map((report) => ({ ...report }))
    : [];

  async function findActiveReports({
    query = '',
    kind = '',
    category = '',
    location = '',
    date = '',
  } = {}) {
    const normalizedQuery = query.trim().toLowerCase();
    const normalizedCategory = category.trim().toLowerCase();
    const normalizedLocation = location.trim().toLowerCase();
    const normalizedDate = date.trim();

    return reports
      .filter((report) => {
        const searchableText =
          `${report.title} ${report.description}`.toLowerCase();

        return (
          report.returnedAt === null &&
          (kind === '' || report.kind === kind) &&
          searchableText.includes(normalizedQuery) &&
          (
            normalizedCategory === '' ||
            report.category.toLowerCase() === normalizedCategory
          ) &&
          report.location.toLowerCase().includes(normalizedLocation) &&
          (
            normalizedDate === '' ||
            report.occurredAt.slice(0, 10) === normalizedDate
          )
        );
      })
      .map((report) => ({ ...report }));
  }

  async function findReportById(id) {
    const report = reports.find((item) => item.id === id);
    return report ? { ...report } : null;
  }

  // Called by the service after validation and ownership assignment.
  async function createReport(details) {
    const id = createId();

    if (reports.some((report) => report.id === id)) {
      throw new Error('A report with this ID already exists.');
    }

    const report = {
      id,
      ownerId: details.ownerId,
      title: details.title,
      description: details.description,
      location: details.location,
      category: details.category,
      kind: details.kind,
      occurredAt: `${details.occurredAt}T00:00:00.000Z`,
      createdAt: now().toISOString(),
      photoUrl: null,
      returnedAt: null,
    };

    reports.unshift(report);
    return { ...report };
  }

  return {
    findActiveReports,
    findReportById,
    createReport,
  };
}

const defaultRepository = createReportRepository();

module.exports = {
  findActiveReports: defaultRepository.findActiveReports,
  findReportById: defaultRepository.findReportById,
  createReport: defaultRepository.createReport,
  createReportRepository,
};