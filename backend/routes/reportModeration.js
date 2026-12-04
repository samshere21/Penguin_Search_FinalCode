const express = require('express');
const { createHash } = require('node:crypto');

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reasons = new Set(['privacy', 'spam', 'inappropriate', 'other']);
const actions = new Set(['keep', 'hide', 'restore']);
const utc = column => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const version = `concat(coalesce(m.revision, 0), ':', ${utc('l.updated_at')})`;

function error(status, code, message) {
  return { status, body: { error: { code, message } } };
}

function missing() {
  return error(404, 'REPORT_NOT_FOUND', 'This report is unavailable.');
}

function stale() {
  return error(409, 'REVIEW_CHANGED', 'This report or its review changed. Refresh it before deciding.');
}

function checkReportId(req, res, next, id) {
  if (id.length === 36 && uuid.test(id)) return next();
  return res.status(404).json(missing().body);
}

function requireJson(req, res, next) {
  if (req.is('application/json')) return next();
  return res.status(415).json(error(415, 'JSON_REQUIRED', 'Send an application/json body.').body);
}

function hasOnlyKeys(value, allowed) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
      && Object.keys(value).every(key => allowed.includes(key));
}

async function lockedChange(db, req, res, expectedRole, operation) {
  const client = await db.connect();
  let releaseError;
  try {
    await client.query('BEGIN');
    // A revoked administrator session cannot finish a write while waiting for
    // another reviewer or a role change. The operator locks this user row too.
    const userId = req.auth.user.id;
    const actor = await client.query(
      'SELECT id FROM public.app_users WHERE id = $1 FOR SHARE', [userId]);
    const tokenHash = createHash('sha256').update(req.get('Authorization').slice(7)).digest('hex');
    const eligible = actor.rows.length && await client.query(`
      SELECT u.display_name FROM public.app_users u
      JOIN public.user_credentials c ON c.user_id = u.id
      JOIN public.auth_sessions s ON s.user_id = u.id
      WHERE u.id = $1 AND s.token_hash = $2 AND s.session_role = $3
        AND u.account_status = 'active' AND c.verified_at IS NOT NULL
        AND s.expires_at > clock_timestamp()
        AND ($3 = 'member' OR (u.app_role = 'moderator' AND EXISTS (
          SELECT 1 FROM public.administrator_credentials a WHERE a.user_id = u.id)))`,
      [userId, tokenHash, expectedRole]);
    let result;
    if (!eligible?.rows?.length) {
      result = error(401, 'AUTHENTICATION_REQUIRED', 'Please sign in again.');
    } else {
      const listing = await client.query(`
        SELECT id, title, type, status, creator_id FROM public.listings
        WHERE id = $1 FOR UPDATE`, [req.params.id]);
      result = listing.rows.length
        ? await operation(client, listing.rows[0], eligible.rows[0].display_name)
        : missing();
    }
    await client.query('COMMIT');
    return res.status(result.status).json(result.body);
  } catch (problem) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) { releaseError = rollbackError; }
    throw problem;
  } finally {
    client.release(releaseError);
  }
}

function createFlagRoutes(db) {
  const router = express.Router();
  router.param('id', checkReportId);
  router.post('/:id/flags', requireJson, express.json({limit:'2kb', inflate:false}), async (req, res) => {
    if (req.auth.user.appRole !== 'member') {
      return res.status(403).json(error(403, 'MEMBER_REQUIRED', 'Use your member sign-in to flag a report.').body);
    }
    const { reason, requestId } = req.body || {};
    if (!hasOnlyKeys(req.body, ['reason', 'requestId']) || !reasons.has(reason) ||
        (requestId !== undefined && (typeof requestId !== 'string' ||
          !((requestId.length === 36 && uuid.test(requestId)) || /^[0-9a-f]{32}$/.test(requestId))))) {
      return res.status(400).json(error(400, 'INVALID_FLAG', 'Choose a flag reason.').body);
    }
    return lockedChange(db, req, res, 'member', async (client, listing) => {
      const userId = req.auth.user.id;
      if (listing.creator_id === userId) {
        return error(403, 'OWN_REPORT', 'You can flag another member’s report.');
      }
      if (requestId) {
        const prior = await client.query(`
          SELECT reason FROM public.report_flag_receipts
          WHERE report_id = $1 AND reporter_id = $2 AND request_id = $3`, [listing.id, userId, requestId]);
        if (prior.rows.length) {
          return prior.rows[0].reason === reason
            ? {status:200, body:{flagged:true}}
            : error(409, 'FLAG_CHANGED', 'Use a new submission for a different reason.');
        }
      }
      const moderation = await client.query('SELECT hidden FROM public.report_moderation WHERE report_id = $1', [listing.id]);
      if (listing.status !== 'active' || moderation.rows[0]?.hidden) return missing();
      const inserted = await client.query(`
        INSERT INTO public.report_flags(report_id, reporter_id, reason)
        VALUES ($1,$2,$3) ON CONFLICT (report_id, reporter_id) WHERE decision_id IS NULL DO NOTHING
        RETURNING id`, [listing.id, userId, reason]);
      if (requestId) {
        // Every successful keyed submission gets a receipt, even if another
        // device already filed this student's flag in the current review.
        await client.query(`
          INSERT INTO public.report_flag_receipts(report_id, reporter_id, request_id, reason)
          VALUES ($1,$2,$3,$4)`, [listing.id, userId, requestId, reason]);
      }
      if (!inserted.rows.length) return {status:200, body:{flagged:true}};
      await client.query(`
        INSERT INTO public.report_moderation(report_id, revision) VALUES ($1,1)
        ON CONFLICT (report_id) DO UPDATE SET revision = report_moderation.revision + 1`, [listing.id]);
      return {status:201, body:{flagged:true}};
    });
  });
  return router;
}

function createDecisionHandler(db) {
  return async (req, res) => {
    const { action, version: submittedVersion, reason: rawReason } = req.body || {};
    const reason = typeof rawReason === 'string' ? rawReason.trim() || null : null;
    if (!hasOnlyKeys(req.body, ['action','version','reason']) || !actions.has(action) ||
        typeof submittedVersion !== 'string' || !submittedVersion.length || submittedVersion.length > 64 ||
        (rawReason != null && typeof rawReason !== 'string') ||
        (reason !== null && (!reason.isWellFormed() || [...reason].length > 300 || /[\u0000-\u001f\u007f]/.test(reason))) ||
        (action === 'hide' && !reason)) {
      return res.status(400).json(error(400, 'INVALID_DECISION',
        'Choose a valid action. To hide a report, enter a reason of 1 to 300 characters.').body);
    }
    return lockedChange(db, req, res, 'moderator', async (client, listing, actorName) => {
      if (!['active','resolved'].includes(listing.status)) return missing();
      const {rows:[state]} = await client.query(`
        SELECT coalesce(m.hidden,false) AS hidden, ${version} AS version,
          EXISTS (SELECT 1 FROM public.report_flags f WHERE f.report_id=l.id AND f.decision_id IS NULL) AS pending
        FROM public.listings l LEFT JOIN public.report_moderation m ON m.report_id=l.id
        WHERE l.id=$1`, [listing.id]);
      if (state.version !== submittedVersion) {
        const prior = await client.query(`
          SELECT 1 FROM public.report_moderation_activity
          WHERE report_id = $1 AND review_version = $2 AND actor_id = $3 AND action = $4
            AND reason IS NOT DISTINCT FROM $5::text`, [listing.id, submittedVersion, req.auth.user.id, action, reason]);
        return prior.rows.length ? {status:200, body:{action}} : stale();
      }
      if (action === 'restore' ? !state.hidden : state.hidden || !state.pending) return stale();
      const activity = await client.query(`
        INSERT INTO public.report_moderation_activity
          (report_id,actor_id,actor_name,title,type,action,reason,review_version)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [listing.id, req.auth.user.id, actorName, listing.title, listing.type, action, reason, submittedVersion]);
      await client.query(`
        UPDATE public.report_flags SET decision_id=$2 WHERE report_id=$1 AND decision_id IS NULL`,
        [listing.id, activity.rows[0].id]);
      await client.query(`
        UPDATE public.report_moderation SET hidden=$2, last_action=$3, reason=$4, revision=revision+1
        WHERE report_id=$1`, [listing.id, action === 'hide', action, reason]);
      return {status:200, body:{action}};
    });
  };
}

module.exports = {createFlagRoutes, createDecisionHandler, checkReportId, requireJson, utc, version};
