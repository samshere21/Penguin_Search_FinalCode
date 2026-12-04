// Message receipts and actionable claims use one database snapshot so the
// account total and conversation totals always describe the same instant.
function attentionSummary(database) {
  return async (req, res) => {
    const { rows } = await database.query(`
      WITH handoffs AS (
        SELECT c.id,
          CASE WHEN (l.type = 'found' AND l.creator_id = $1::uuid)
                  OR (l.type = 'lost' AND c.claimant_id = $1::uuid)
            THEN c.finder_confirmed_at IS NULL
            ELSE c.claimant_confirmed_at IS NULL
          END AS needs_confirmation
        FROM public.claims c JOIN public.listings l ON l.id = c.listing_id
        WHERE c.status = 'approved' AND l.status = 'active'
          AND (l.creator_id = $1 OR c.claimant_id = $1)
      ), unread AS (
        SELECT m.claim_id, count(*) AS n
        FROM handoffs h JOIN public.claim_messages m ON m.claim_id = h.id
        WHERE m.sender_id <> $1 AND m.recipient_read_at IS NULL
        GROUP BY m.claim_id
      )
      SELECT
        (SELECT count(*)::int FROM public.claims c JOIN public.listings l ON l.id = c.listing_id
         WHERE c.status = 'pending' AND l.status = 'active' AND l.creator_id = $1) AS "pendingReviews",
        (SELECT count(*)::int FROM handoffs WHERE needs_confirmation) AS "pendingReturns",
        COALESCE(sum(n), 0)::int AS "unreadMessages",
        COALESCE(jsonb_object_agg(claim_id, n), '{}'::jsonb) AS "unreadByClaim"
      FROM unread`, [req.auth.user.id]);
    res.json(rows[0]);
  };
}

module.exports = { attentionSummary };
