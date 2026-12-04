const express = require('express');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// These messages come from the team's database migration 005.
const conflicts = new Set([
  'Only active found listings can have claims reviewed.',
  'Only active listings can have claims reviewed.',
  'Claim changed or was removed; refresh and try again.',
  'Only pending claims can be reviewed.',
  'The claimant account is not active.',
  'Another claim is already approved for this listing.',
]);

function createClaimReviewRoutes(database) {
  const router = express.Router();

  router.get('/received', async (req, res) => {
    const { rows } = await database.query(
      `SELECT c.id, c.listing_id AS "reportId", l.title AS "reportTitle", l.type AS kind,
              c.evidence_text AS evidence, c.status, c.created_at AS "createdAt"
       FROM public.claims c
       JOIN public.listings l ON l.id = c.listing_id
       WHERE l.creator_id = $1::uuid
         AND l.status = 'active' AND c.status = 'pending'
       ORDER BY c.created_at, c.id`,
      [req.auth.user.id],
    );

    res.json({ count: rows.length, claims: rows });
  });

  router.post('/:id/review', express.json({ limit: '2kb', inflate: false }), async (req, res) => {
    function fail(status, code, message) {
      return res.status(status).json({ error: { code, message } });
    }

    const id = req.params.id;

    if (id.length !== 36 || !UUID.test(id)) {
      return fail(400, 'INVALID_CLAIM_ID', 'Use a valid claim ID.');
    }

    if (!req.is('application/json')) {
      return fail(415, 'JSON_REQUIRED', 'Send an application/json request body.');
    }

    const decision = req.body?.decision;

    if (!['approved', 'rejected'].includes(decision)) {
      return fail(400, 'INVALID_DECISION', 'Use approved or rejected.');
    }

    try {
      const { rows } = await database.query(
        `WITH actor AS (
           SELECT id FROM public.app_users
           WHERE id = $2::uuid AND account_status = 'active' FOR SHARE
         )
         SELECT r.id, r.listing_id AS "reportId", r.status, r.reviewed_at AS "reviewedAt"
         FROM actor CROSS JOIN LATERAL public.review_claim($1::uuid, actor.id, $3::text) r`,
        [id, req.auth.user.id, decision],
      );

      if (!rows.length) {
        return fail(403, 'ACCOUNT_INACTIVE', 'An active account is required.');
      }

      return res.json({ claim: rows[0] });
    } catch (error) {
      const hidden = error.code === '42501' &&
        error.message === 'Only the listing creator can review this claim.';

      const missing = error.code === 'P0001' &&
        ['Claim not found.', 'Listing not found.'].includes(error.message);

      if (hidden || missing) {
        return fail(404, 'CLAIM_NOT_FOUND', 'Claim not found.');
      }

      if (error.code === 'P0001' && conflicts.has(error.message)) {
        return fail(409, 'REVIEW_CONFLICT', 'Review unavailable. Refresh your received claims.');
      }

      throw error;
    }
  });

  return router;
}

module.exports = { createClaimReviewRoutes };