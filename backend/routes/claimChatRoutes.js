function createClaimChatRoutes(db) {
  const express = require('express');
  const router = express.Router();
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

  const allowed = `
    SELECT c.id FROM public.claims c
    JOIN public.listings l ON l.id = c.listing_id
    WHERE c.id = $1 AND c.status = 'approved' AND l.status = 'active'
      AND ($2::uuid = l.creator_id OR $2::uuid = c.claimant_id)`;

  router.param('chatId', (req, res, next, id) =>
    uuid.test(id) ? next() : res.sendStatus(404));

  router.get('/:chatId/messages', async (req, res) => {
    const before = req.query.before;
    if (before !== undefined &&
        (typeof before !== 'string' || !/^[1-9][0-9]{0,18}$/.test(before))) {
      return res.sendStatus(400);
    }

    const { rows } = await db.query(`
      SELECT m.id::text, m.body, m.sender_id = $2::uuid AS mine
      FROM (${allowed}) a LEFT JOIN LATERAL (
        SELECT id, body, sender_id FROM public.claim_messages
        WHERE claim_id = a.id AND ($3::numeric IS NULL OR id < $3::numeric)
        ORDER BY id DESC LIMIT 41
      ) m ON true ORDER BY m.id DESC`,
      [req.params.chatId, req.auth.user.id, before ?? null]);

    if (!rows.length) return res.sendStatus(404);
    res.json({
      messages: rows.filter(row => row.id).slice(0, 40),
      more: rows.length > 40,
    });
  });

  router.post('/:chatId/messages/read', express.json({ limit: '4kb', inflate: false }), async (req, res) => {
    if (!req.is('application/json')) return res.sendStatus(415);
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 40 ||
        ids.some(id => typeof id !== 'string' || !/^[1-9][0-9]{0,18}$/.test(id) ||
          (id.length === 19 && id > '9223372036854775807'))) {
      return res.sendStatus(400);
    }
    // In this two-person chat each message has a single recipient. A read
    // marks just their listed incoming messages, including on a repeated request.
    const { rows } = await db.query(`
      WITH thread AS (${allowed}), marked AS (
        UPDATE public.claim_messages m SET recipient_read_at = statement_timestamp()
        FROM thread
        WHERE m.claim_id = thread.id AND m.sender_id <> $2::uuid
          AND m.id = ANY($3::bigint[]) AND m.recipient_read_at IS NULL
      )
      SELECT id FROM thread`, [req.params.chatId, req.auth.user.id, ids]);

    return res.sendStatus(rows.length ? 204 : 404);
  });

  router.post('/:chatId/messages', express.json({ limit: '16kb' }), async (req, res) => {
    const user = req.auth.user.id;
    const id = req.params.chatId;
    const { body, key } = req.body ?? {};

    if (typeof body !== 'string' || !body.trim() || [...body].length > 1000 ||
        body.includes('\0') || !body.isWellFormed() ||
        typeof key !== 'string' || !/^[0-9a-f]{32}$/.test(key)) {
      return res.sendStatus(400);
    }

    const args = [id, user, key, body.trim()];
    const saved = await db.query(`
      INSERT INTO public.claim_messages (claim_id, sender_id, send_key, body)
      SELECT a.id, $2::uuid, $3, $4 FROM (${allowed}) a
      ON CONFLICT (claim_id, sender_id, send_key) DO NOTHING RETURNING id`, args);

    if (saved.rows.length) return res.sendStatus(201);

    const prior = await db.query(`
      SELECT m.body FROM (${allowed}) a
      JOIN public.claim_messages m ON m.claim_id = a.id
      WHERE m.sender_id = $2::uuid AND m.send_key = $3`, args.slice(0, 3));

    if (!prior.rows.length) return res.sendStatus(404);
    return res.sendStatus(prior.rows[0].body === body.trim() ? 200 : 409);
  });

  return router;
}
module.exports = { createClaimChatRoutes };
