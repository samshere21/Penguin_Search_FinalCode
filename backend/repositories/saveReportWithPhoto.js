const { validateReportDetails } = require('../validation/reportValidation');

// ownerId comes from the verified session.
// photo describes a file that the backend has already stored.
async function saveReportWithPhoto(database, ownerId, input, photo) {
  const details = validateReportDetails(input);

  if (!details.ok) {
    return {
      ok: false,
      status: 400,
      error: { code: 'INVALID_REPORT', fields: details.errors },
    };
  }

  if (
    !photo ||
    typeof photo.objectKey !== 'string' ||
    !photo.objectKey.trim() ||
    !['image/jpeg', 'image/png'].includes(photo.contentType) ||
    !Number.isInteger(photo.sizeBytes) ||
    photo.sizeBytes < 1 ||
    photo.sizeBytes > 5000000
  ) {
    throw new TypeError('A stored JPEG or PNG with a valid byte count is required.');
  }

  const {
    kind, title, description, category, location, occurredAt,
  } = details.value;

  // One SQL statement saves both records together.
  const { rows } = await database.query(
    `WITH actor AS (
       SELECT id FROM public.app_users
       WHERE id = $1::uuid AND account_status = 'active' FOR SHARE
     ), listing AS (
       INSERT INTO public.listings
         (creator_id, type, title, description, category, location_label, item_date)
       SELECT id, $2, $3, $4, $5, $6, $7::date FROM actor
       RETURNING id
     )
     INSERT INTO public.listing_images
       (listing_id, object_key, content_type, size_bytes, sort_order)
     SELECT id, $8, $9, $10::integer, 1 FROM listing
     RETURNING listing_id AS "reportId", id AS "imageId"`,
    [
      ownerId, kind, title, description, category, location, occurredAt,
      photo.objectKey, photo.contentType, photo.sizeBytes,
    ],
  );

  if (!rows.length) {
    return {
      ok: false,
      status: 403,
      error: { code: 'ACCOUNT_INACTIVE' },
    };
  }

  return { ok: true, status: 201, ...rows[0] };
}

module.exports = { saveReportWithPhoto };