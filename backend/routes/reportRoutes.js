const express = require('express');
const {
  isValidCalendarDate,
} = require('../validation/reportValidation');

function createReportRoutes(repository) {
  const router = express.Router();

  function reject(res, code, message) {
    return res.status(400).json({
      error: { code, message },
    });
  }

  router.get('/', async (req, res) => {
    const query = req.query.q ?? '';
    const requestedKind = req.query.kind ?? '';
    const category = req.query.category ?? '';
    const location = req.query.location ?? '';
    const requestedDate = req.query.date ?? '';

    if (typeof query !== 'string') {
      return reject(
        res,
        'INVALID_QUERY',
        'q must be a single text value.',
      );
    }

    if (
      typeof requestedKind !== 'string' ||
      !['', 'lost', 'found'].includes(
        requestedKind.trim().toLowerCase(),
      )
    ) {
      return reject(
        res,
        'INVALID_KIND',
        'kind must be lost or found, or left empty.',
      );
    }

    if (typeof category !== 'string') {
      return reject(
        res,
        'INVALID_CATEGORY',
        'category must be a single text value.',
      );
    }

    if (typeof location !== 'string') {
      return reject(
        res,
        'INVALID_LOCATION',
        'location must be a single text value.',
      );
    }

    if (
      typeof requestedDate !== 'string' ||
      (
        requestedDate.trim() !== '' &&
        !isValidCalendarDate(requestedDate.trim())
      )
    ) {
      return reject(
        res,
        'INVALID_DATE',
        'date must be a valid calendar date in YYYY-MM-DD format, or left empty.',
      );
    }

    const reports = await repository.findActiveReports({
      query,
      kind: requestedKind.trim().toLowerCase(),
      category,
      location,
      date: requestedDate.trim(),
    });

    res.status(200).json({
      count: reports.length,
      reports,
    });
  });

  router.get('/:id', async (req, res) => {
    const report = await repository.findReportById(
      req.params.id, req.auth?.user.id,
    );

    if (!report) {
      return res.status(404).json({
        error: {
          code: 'REPORT_NOT_FOUND',
          message: 'Report not found.',
        },
      });
    }

    res.status(200).json({ report });
  });

  return router;
}

module.exports = { createReportRoutes };