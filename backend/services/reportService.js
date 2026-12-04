const reportRepository = require('../repositories/reportRepository');

const {
  validateReportDetails,
} = require('../validation/reportValidation');

function createReportService(repository) {
  async function createReport(input, authenticatedUserId) {
    // This ID must come from verified sign-in, never from the request body.
    // Checking that an ID is present does not authenticate a user.
    if (
      typeof authenticatedUserId !== 'string' ||
      authenticatedUserId.trim() === ''
    ) {
      return {
        ok: false,
        status: 401,
        error: {
          code: 'AUTHENTICATION_REQUIRED',
          message: 'Sign-in is required to create a report.',
        },
      };
    }

    const validation = validateReportDetails(input);

    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        error: {
          code: 'INVALID_REPORT',
          message: 'Check the report details.',
          fields: validation.errors,
        },
      };
    }

    const report = await repository.createReport({
      ...validation.value,
      ownerId: authenticatedUserId.trim(),
    });

    return { ok: true, report };
  }

  return { createReport };
}

const defaultService = createReportService(reportRepository);

module.exports = {
  createReport: defaultService.createReport,
  createReportService,
};