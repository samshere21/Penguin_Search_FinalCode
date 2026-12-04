const { isValidCalendarDate } = require('../validation/reportValidation');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COLUMNS = `
  id, creator_id, title, description, location_label, category, type,
  to_char(item_date, 'YYYY-MM-DD') AS item_date, created_at, resolved_at,
  (SELECT md5(i.object_key) FROM public.listing_images i
   WHERE i.listing_id = listings.id AND i.sort_order = 1
     AND i.object_key LIKE 'local-v1/%') AS photo_version
`;

function validId(value) {
  return typeof value === 'string' && value.length === 36 && UUID.test(value);
}

function timestamp(value) {
  return value instanceof Date ? value.toISOString() : value;
}

function mapListing(row) {
  return {
    id: row.id,
    ownerId: row.creator_id,
    title: row.title,
    description: row.description,
    location: row.location_label,
    category: row.category,
    kind: row.type,
    occurredAt: row.item_date,
    createdAt: timestamp(row.created_at),
    photoUrl: row.photo_version ? '/api/reports/' + row.id + '/photo?v=' + row.photo_version : null,
    ...(row.moderation ? { moderation: row.moderation } : {}),
    returnedAt: timestamp(row.resolved_at),
  };
}

function createPostgresReportRepository(database) {
  async function findActiveReports(filters = {}) {
    if (!filters || typeof filters !== 'object' || Array.isArray(filters)) {
      throw new TypeError('Filters must be an object.');
    }

    const { query = '', kind = '', category = '', location = '', date = '' } = filters;

    if (![query, kind, category, location, date].every(v => typeof v === 'string')) {
      throw new TypeError('Filter values must be text.');
    }

    const normalizedKind = kind.trim().toLowerCase();
    const normalizedDate = date.trim();

    if (!['', 'lost', 'found'].includes(normalizedKind)) {
      throw new TypeError('Invalid report kind.');
    }

    if (normalizedDate && !isValidCalendarDate(normalizedDate)) {
      throw new TypeError('Invalid item date.');
    }

    const result = await database.query(
      `SELECT ${COLUMNS} FROM public.listings
       WHERE status = 'active'
         AND NOT EXISTS (SELECT 1 FROM public.report_moderation m WHERE m.report_id = listings.id AND m.hidden)
         AND strpos(lower(title || ' ' || description), $1) > 0
         AND ($2 = '' OR type = $2)
         AND ($3 = '' OR lower(category) = $3)
         AND ($4 = '' OR strpos(lower(coalesce(location_label, '')), $4) > 0)
         AND ($5::date IS NULL OR item_date = $5::date)
       ORDER BY created_at DESC, id`,
      [
        query.trim().toLowerCase(),
        normalizedKind,
        category.trim().toLowerCase(),
        location.trim().toLowerCase(),
        normalizedDate || null,
      ],
    );

    return result.rows.map(mapListing);
  }

  const notice = `CASE WHEN m.last_action IS NOT NULL THEN
    jsonb_build_object('hidden', m.hidden, 'decision', m.last_action, 'reason', m.reason, 'version', m.revision)
    END`;

  async function findReportById(id, viewerId = null) {
    if (!validId(id)) return null;

    const result = await database.query(
      `SELECT ${COLUMNS}, CASE WHEN creator_id = $2::uuid THEN ${notice} END AS moderation
       FROM public.listings LEFT JOIN public.report_moderation m ON m.report_id = listings.id
       WHERE id = $1::uuid AND (
         (status = 'active' AND NOT coalesce(m.hidden, false)) OR
         (creator_id = $2::uuid AND status IN ('active','resolved'))
       )`,
      [id, viewerId],
    );

    return result.rows.length ? mapListing(result.rows[0]) : null;
  }

  async function findMyReports(ownerId, view = 'active') {
    if (!validId(ownerId)) throw new TypeError('A valid owner ID is required.');
    if (!['active', 'history'].includes(view)) throw new TypeError('Invalid report view.');

    const history = view === 'history';

    const result = await database.query(
      `SELECT ${COLUMNS}, ${notice} AS moderation
       FROM public.listings LEFT JOIN public.report_moderation m ON m.report_id = listings.id
       WHERE creator_id = $1::uuid AND status = $2
       ORDER BY ${history ? 'resolved_at' : 'created_at'} DESC NULLS LAST, id`,
      [ownerId, history ? 'resolved' : 'active'],
    );

    return result.rows.map(mapListing);
  }

  return { findActiveReports, findReportById, findMyReports };
}

module.exports = { createPostgresReportRepository, mapListing };