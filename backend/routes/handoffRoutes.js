const express = require('express');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createHandoffRoutes(database) {
  const router = express.Router();

  router.get('/history', async (req, res) => {
    const { rows } = await database.query(
      `SELECT l.title, l.type AS kind, l.resolved_at AS "returnedAt",
              CASE WHEN l.creator_id = $1::uuid THEN l.id END AS "reportId",
              CASE WHEN l.creator_id = $1::uuid AND m.last_action IS NOT NULL THEN
                jsonb_build_object('hidden',m.hidden,'decision',m.last_action,'reason',m.reason,'version',m.revision)
              END AS moderation,
              CASE WHEN (l.type = 'found' AND l.creator_id = $1::uuid) OR (l.type = 'lost' AND c.claimant_id = $1::uuid) THEN 'finder' ELSE 'claimant' END AS role
       FROM public.listings l JOIN public.claims c ON c.listing_id = l.id
       LEFT JOIN public.report_moderation m ON m.report_id = l.id
       WHERE l.status = 'resolved' AND c.status = 'approved'
         AND c.finder_confirmed_at IS NOT NULL AND c.claimant_confirmed_at IS NOT NULL
         AND (l.creator_id = $1 OR c.claimant_id = $1)
       ORDER BY l.resolved_at DESC, l.id`,
      [req.auth.user.id]
    );
    res.json({ returns: rows });
  });

  router.get('/handoffs', async (req, res) => {
    const { rows } = await database.query(
      `SELECT c.id AS "claimId", l.id AS "reportId", l.title, l.type AS kind,
              CASE WHEN (l.type = 'found' AND l.creator_id = $1::uuid) OR (l.type = 'lost' AND c.claimant_id = $1::uuid) THEN 'finder' ELSE 'claimant' END AS role,
              c.finder_confirmed_at AS "finderConfirmedAt",
              c.claimant_confirmed_at AS "claimantConfirmedAt"
       FROM public.claims c JOIN public.listings l ON l.id = c.listing_id
       WHERE c.status = 'approved' AND l.status = 'active'
         AND (l.creator_id = $1::uuid OR c.claimant_id = $1::uuid)
       ORDER BY c.reviewed_at, c.id`,
      [req.auth.user.id],
    );

    res.json({ count: rows.length, handoffs: rows });
  });

  router.post('/:id/confirm-return', async (req, res) => {
    const id = req.params.id;

    if (id.length !== 36 || !UUID.test(id)) {
      return res.status(400).json({
        error: {
          code: 'INVALID_CLAIM_ID',
          message: 'Use a valid claim ID.',
        },
      });
    }

    try {
      const { rows } = await database.query(
        `WITH actor AS (
           SELECT id FROM public.app_users
           WHERE id = $2::uuid AND account_status = 'active' FOR SHARE
         )
         SELECT r.claim_id AS "claimId", r.listing_status AS "listingStatus",
                r.finder_confirmed_at AS "finderConfirmedAt",
                r.claimant_confirmed_at AS "claimantConfirmedAt"
         FROM actor CROSS JOIN LATERAL public.confirm_return($1::uuid, actor.id) r`,
        [id, req.auth.user.id],
      );

      if (!rows.length) {
        return res.status(403).json({
          error: {
            code: 'ACCOUNT_INACTIVE',
            message: 'An active account is required.',
          },
        });
      }

      return res.json({ handoff: rows[0] });
    } catch (error) {
      const unrelated = error.code === '42501' &&
        error.message === 'Only the finder or approved claimant can confirm return.';

      if (unrelated || error.code === 'P0002') {
        return res.status(404).json({
          error: { code: 'CLAIM_NOT_FOUND', message: 'Claim not found.' },
        });
      }

      const changed = error.code === 'P0001' &&
        error.message === 'Claim changed or was removed; refresh and try again.';

      if (changed || error.code === '23514') {
        return res.status(409).json({
          error: {
            code: 'RETURN_UNAVAILABLE',
            message: 'This claim is unavailable for return confirmation.',
          },
        });
      }

      throw error;
    }
  });

  return router;
}

module.exports = { createHandoffRoutes };