const express = require('express');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createClaimRoutes(database) {
  const router = express.Router();

  router.post('/', express.json({ limit: '32kb', inflate: false }), async (req, res) => {
    function reject(status, code, message) {
      return res.status(status).json({ error: { code, message } });
    }

    if (!req.is('application/json')) {
      return reject(415, 'JSON_REQUIRED', 'Send an application/json request body.');
    }

    const { reportId, evidence } = req.body || {};

    if (typeof reportId !== 'string' || reportId.length !== 36 || !UUID.test(reportId)) {
      return reject(400, 'INVALID_REPORT_ID', 'Use a valid report ID.');
    }

    const text = typeof evidence === 'string' ? evidence.trim() : '';

    if (!text || !text.isWellFormed() || text.includes('\0') || [...text].length > 2000) {
      return reject(
        400,
        'INVALID_EVIDENCE',
        'Describe an identifying detail in 1 to 2000 characters.',
      );
    }

    try {
      // The session identifies the claimant. The database assigns pending status.
      const result = await database.query(
        `WITH actor AS (
           SELECT id FROM public.app_users
           WHERE id = $2::uuid AND account_status = 'active' FOR SHARE
         )
         INSERT INTO public.claims (listing_id, claimant_id, evidence_text)
         SELECT $1::uuid, actor.id, $3 FROM actor
         RETURNING id, listing_id AS "reportId", status, created_at AS "createdAt"`,
        [reportId, req.auth.user.id, text],
      );

      if (!result.rows.length) {
        return reject(403, 'ACCOUNT_INACTIVE', 'An active account is required.');
      }

      return res.status(201).json({ claim: result.rows[0] });
    } catch (error) {
      if (error.code === '23505' && error.constraint === 'claims_one_per_user_listing') {
        return reject(409, 'ALREADY_CLAIMED', 'You already responded to this report.');
      }

      if (error.code === '23503') {
        return reject(404, 'REPORT_NOT_FOUND', 'Report not found.');
      }

      if (error.code === '23514') {
        return reject(
          409,
          'REPORT_NOT_CLAIMABLE',
          'Choose an active report posted by someone else.',
        );
      }

      throw error;
    }
  });

  return router;
}

module.exports = { createClaimRoutes };