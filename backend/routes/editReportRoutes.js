const express = require('express');
const { validateReportDetails } = require('../validation/reportValidation');

const reportId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fields = ['title', 'description', 'location', 'category', 'occurredAt'];

function isSnapshot(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object') return false;
  return Object.keys(value).length === fields.length && fields.every(key => {
    if (!Object.hasOwn(value, key)) return false;
    const v = value[key];
    return v === null || (typeof v === 'string' && v.isWellFormed() && !v.includes('\0'));
  });
}

// Lock before comparing so concurrent edits and return confirmations are serialized.
// An identical retry succeeds without changing the listing's update timestamp.
const save = `
  WITH actor AS (
    SELECT id FROM public.app_users
    WHERE id = $2::uuid AND account_status = 'active' FOR SHARE
  ), owned AS (
    SELECT l.id, l.status, jsonb_build_object(
      'title', l.title, 'description', l.description, 'location', l.location_label,
      'category', l.category, 'occurredAt', to_char(l.item_date, 'YYYY-MM-DD')
    ) AS details
    FROM public.listings l JOIN actor ON l.creator_id = actor.id
    WHERE l.id = $1::uuid FOR UPDATE OF l
  ), saved AS (
    UPDATE public.listings l
    SET title = $4::jsonb->>'title', description = $4::jsonb->>'description',
        location_label = $4::jsonb->>'location', category = $4::jsonb->>'category',
        item_date = ($4::jsonb->>'occurredAt')::date
    FROM owned
    WHERE l.id = owned.id AND owned.status = 'active'
      AND owned.details = $3::jsonb AND owned.details <> $4::jsonb
    RETURNING l.id
  )
  SELECT CASE
    WHEN NOT EXISTS (SELECT FROM actor) THEN 'inactive'
    WHEN NOT EXISTS (SELECT FROM owned) THEN 'missing'
    WHEN (SELECT status FROM owned) <> 'active' THEN 'closed'
    WHEN EXISTS (SELECT FROM saved) OR (SELECT details FROM owned) = $4::jsonb THEN 'saved'
    ELSE 'conflict'
  END AS outcome`;

function createEditReportRoutes(database) {
  const router = express.Router();
  const parse = express.json({ limit: '64kb', inflate: false });
  router.put('/:id/details', parse, async (req, res) => {
    function reject(status, code, message) {
      return res.status(status).json({ error: { code, message } });
    }
    if (!req.is('application/json')) return reject(415, 'JSON_REQUIRED', 'Send a JSON request body.');
    if (!reportId.test(req.params.id) || req.params.id.length !== 36) {
      return reject(400, 'INVALID_REPORT_ID', 'Use a valid report ID.');
    }
    const { original, details } = req.body ?? {};
    if (!isSnapshot(original) || !isSnapshot(details)) {
      return reject(400, 'INVALID_REPORT', 'Send the five original and updated report fields.');
    }
    const checked = validateReportDetails(details, { requireKind: false });
    if (!checked.ok) {
      return res.status(400).json({ error: { code: 'INVALID_REPORT', fields: checked.errors } });
    }

    const result = await database.query(save, [
      req.params.id, req.auth.user.id, JSON.stringify(original), JSON.stringify(checked.value),
    ]);
    switch (result.rows[0].outcome) {
      case 'saved': return res.status(204).end();
      case 'inactive': return reject(403, 'ACCOUNT_INACTIVE', 'An active account is required.');
      case 'missing': return reject(404, 'REPORT_NOT_FOUND', 'This report is unavailable to edit.');
      case 'closed': return reject(409, 'REPORT_CLOSED', 'This report is no longer active.');
      case 'conflict': return reject(409, 'REPORT_EDIT_CONFLICT', 'This report changed. Reopen it to edit the latest details.');
      default: throw new Error('Unexpected report edit result.');
    }
  });
  return router;
}

module.exports = { createEditReportRoutes };
