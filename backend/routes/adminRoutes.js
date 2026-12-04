const express = require('express');
const {createDecisionHandler, checkReportId, requireJson, utc, version} = require('./reportModeration');
const {createReviewPhotoHandler} = require('./reportPhotos');

const pageSize = 25;
const cursorPattern = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)~([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/;
function parseCursor(value) {
  if (typeof value !== 'string' || value.length !== 64) return null;
  const match = cursorPattern.exec(value);
  if (!match || match[1].startsWith('0000')) return null;
  const milliseconds = match[1].slice(0, 23) + 'Z';
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== milliseconds) return null;
  return [match[1], match[2]];
}

function pageInput(query, extraKeys = []) {
  if (Object.keys(query).some(key => key !== 'cursor' && !extraKeys.includes(key))) return null;
  return query.cursor === undefined ? [null, null] : parseCursor(query.cursor);
}

function invalidPage(res) {
  return res.status(400).json({error:{code:'INVALID_PAGE',message:'Check the search or refresh this list.'}});
}

function page(rows, field, timeField = 'createdAt') {
  const shown = rows.slice(0, pageSize);
  const last = shown.at(-1);
  const nextCursor = rows.length > pageSize ? last[timeField] + '~' + last.id : null;
  return {[field]:shown, nextCursor};
}

function createAdminRoutes(database, photoDir) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (req.auth?.user?.appRole === 'moderator') return next();
    return res.status(403).json({
      error: { code: 'ADMIN_REQUIRED', message: 'Administrator access is required.' },
    });
  });
  router.param('id', checkReportId);

  router.get('/reports', async (req, res) => {
    const cursor = pageInput(req.query, ['q', 'visibility']);
    const { q, visibility } = req.query;
    if (!cursor || (q !== undefined && (typeof q !== 'string' || q.length > 120 || q.includes('\0'))) ||
        (visibility !== undefined && !['all', 'visible', 'hidden'].includes(visibility))) {
      return invalidPage(res);
    }
    const args = [...cursor, pageSize + 1];
    const search = q?.trim();
    if (search) args.push(search);
    const filter = visibility === 'hidden' ? 'AND m.hidden' :
      visibility === 'visible' ? 'AND NOT coalesce(m.hidden,false)' : '';
    const {rows} = await database.query(`
      SELECT l.id, l.type, l.title, l.status, ${utc('l.created_at')} AS "createdAt"
        ${visibility ? ', coalesce(m.hidden,false) AS hidden' : ''}
      FROM public.listings l
      ${visibility ? 'LEFT JOIN public.report_moderation m ON m.report_id=l.id' : ''}
      WHERE l.status IN ('active','resolved') ${filter}
        AND ($1::timestamptz IS NULL OR (l.created_at,l.id) < ($1::timestamptz,$2::uuid))
        ${search ? 'AND strpos(lower(l.title),lower($4::text)) > 0' : ''}
      ORDER BY l.created_at DESC, l.id DESC LIMIT $3`, args);
    return res.json(page(rows, 'reports'));
  });

  router.get('/review-queue', async (req, res) => {
    const cursor = pageInput(req.query);
    if (!cursor) return invalidPage(res);
    // One statement keeps the badge total consistent with the queue, even when
    // the requested last page became empty while the administrator was browsing.
    const {rows:[data]} = await database.query(`
      WITH grouped AS (
        SELECT report_id, reason, count(*)::int AS n, min(created_at) AS first_at
        FROM public.report_flags WHERE decision_id IS NULL GROUP BY report_id, reason
      ), queued AS (
        SELECT l.id, l.type, l.title, l.status, ${utc('l.created_at')} AS "createdAt",
          sum(g.n)::int AS "flagCount", jsonb_object_agg(g.reason,g.n) AS reasons,
          min(g.first_at) AS first_at
        FROM grouped g JOIN public.listings l ON l.id=g.report_id
        WHERE l.status IN ('active','resolved') GROUP BY l.id
      ), selected AS (
        SELECT id,type,title,status,"createdAt","flagCount",reasons, ${utc('first_at')} AS "queuedAt"
        FROM queued WHERE $1::timestamptz IS NULL OR (first_at,id) > ($1::timestamptz,$2::uuid)
        ORDER BY first_at,id LIMIT $3
      )
      SELECT (SELECT count(*)::int FROM queued) AS total,
             coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s."queuedAt",s.id) FROM selected s),'[]') AS reports`,
      [...cursor, pageSize+1]);
    const result = page(data.reports, 'reports', 'queuedAt');
    res.json({total:data.total, nextCursor:result.nextCursor,
      reports:result.reports.map(({queuedAt, ...report}) => report)});
  });

  router.get('/reports/:id', async (req, res) => {
    const {rows} = await database.query(`
      SELECT l.id, l.type, l.title, l.status, ${utc('l.created_at')} AS "createdAt",
        l.description, l.location_label AS location, l.category,
        EXISTS (SELECT 1 FROM public.listing_images i WHERE i.listing_id=l.id AND i.sort_order=1
          AND i.object_key LIKE 'local-v1/%') AS "hasPhoto",
        coalesce(m.hidden,false) AS hidden, ${version} AS version, m.last_action AS decision,
        m.reason AS "decisionReason", flags."flagCount", flags.reasons
      FROM public.listings l LEFT JOIN public.report_moderation m ON m.report_id=l.id
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(n),0)::int AS "flagCount", coalesce(jsonb_object_agg(reason,n),'{}') AS reasons
        FROM (SELECT f.reason, count(*)::int AS n FROM public.report_flags f
              WHERE f.report_id=l.id AND f.decision_id IS NULL GROUP BY f.reason) g
      ) flags
      WHERE l.id=$1 AND l.status IN ('active','resolved')`, [req.params.id]);
    if (!rows.length) {
      return res.status(404).json({error:{code:'REPORT_NOT_FOUND',message:'This report is unavailable.'}});
    }
    res.json({report:rows[0]});
  });

  router.get('/reports/:id/photo', createReviewPhotoHandler(database, photoDir));
  router.post('/reports/:id/decisions', requireJson, express.json({limit:'4kb',inflate:false}),
      createDecisionHandler(database));

  router.get('/activity', async (req, res) => {
    const cursor = pageInput(req.query);
    if (!cursor) return invalidPage(res);
    const {rows} = await database.query(`
      SELECT id, report_id AS "reportId", title, type, action, reason, actor_name AS "actorName",
        ${utc('created_at')} AS "createdAt" FROM public.report_moderation_activity
      WHERE $1::timestamptz IS NULL OR (created_at,id) < ($1::timestamptz,$2::uuid)
      ORDER BY created_at DESC,id DESC LIMIT $3`, [...cursor,pageSize+1]);
    res.json(page(rows, 'activity'));
  });
  return router;
}

module.exports = { createAdminRoutes };
