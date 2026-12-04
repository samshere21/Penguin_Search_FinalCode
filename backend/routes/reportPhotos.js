const express = require('express');
const sharp = require('sharp');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { validateReportDetails } = require('../validation/reportValidation');
const { saveReportWithPhoto } = require('../repositories/saveReportWithPhoto');

const maxBytes = 5000000;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const jpeg = Buffer.from('ffd8ff', 'hex');

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const validId = new RegExp('^' + uuid + '$', 'i');
const validKey = new RegExp('^local-v1/' + uuid + '[.]jpg$');

async function preparePhoto(text) {
  if (
    typeof text !== 'string' ||
    !text.length ||
    text.length > 4 * Math.ceil(maxBytes / 3)
  ) {
    return null;
  }

  const input = Buffer.from(text, 'base64');

  if (input.length > maxBytes || input.toString('base64') !== text) {
    return null;
  }

  const isPng = input.subarray(0, 8).equals(png);
  if (!isPng && !input.subarray(0, 3).equals(jpeg)) return null;

  try {
    const bytes = await sharp(input, {
      limitInputPixels: 25000000,
      failOn: 'warning',
    })
      .autoOrient()
      .resize({
        width: 1600,
        height: 1600,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: 'white' })
      .jpeg({ quality: 85 })
      .toBuffer();

    return bytes.length <= maxBytes ? bytes : null;
  } catch {
    return null;
  }
}

function photoRoot(root) {
  return path.resolve(root || process.env.PENGUIN_PHOTO_DIR || path.join(os.homedir(), 'PenguinSearchData', 'photos'));
}

function isLocalKey(key) {
  return typeof key === 'string' && key.length === 49 && validKey.test(key);
}

function photoReader(database, root, review) {
  return async (req, res) => {
    if (review && req.auth.user.appRole !== 'moderator') return res.sendStatus(403);
    const missing = () => res.status(404).json({
      error: { code: 'PHOTO_NOT_FOUND' },
    });

    if (!validId.test(req.params.id) || req.params.id.length !== 36) {
      return missing();
    }

    const { rows } = await database.query(
      `SELECT i.object_key FROM public.listing_images i
       JOIN public.listings l ON l.id = i.listing_id
       WHERE l.id = $1::uuid AND i.sort_order = 1
         AND l.status IN ('active', 'resolved')
         ${review ? '' : `AND (l.creator_id = $2::uuid OR (l.status = 'active' AND NOT EXISTS (
           SELECT 1 FROM public.report_moderation m WHERE m.report_id = l.id AND m.hidden
         )))`}`,
      review ? [req.params.id] : [req.params.id, req.auth.user.id],
    );

    const key = rows[0]?.object_key;
    if (!isLocalKey(key)) return missing();

    res.set('X-Content-Type-Options', 'nosniff');
    res.type('jpeg').sendFile(key, { root, cacheControl: false });
  };
}

function createReviewPhotoHandler(database, root) {
  return photoReader(database, photoRoot(root), true);
}

async function storePhoto(root, bytes) {
  const key = 'local-v1/' + randomUUID() + '.jpg';
  const file = path.join(root, key);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const handle = await fs.open(file, 'wx', 0o600);
  try {
    try { await handle.writeFile(bytes); }
    finally { await handle.close(); }
  } catch (error) {
    await fs.rm(file, { force: true });
    throw error;
  }
  return key;
}

function createReportPhotos(database, directory) {
  const router = express.Router();
  const root = photoRoot(directory);
  const parse = express.json({ limit: '7mb', inflate: false });
  let uploads = 0;

  const upload = handler => async (req, res) => {
    if (!req.is('application/json')) {
      return res.status(415).json({ error: { code: 'JSON_REQUIRED' } });
    }

    if (uploads >= 2) {
      return res.set('Retry-After', '2').status(503).json({
        error: { code: 'UPLOAD_BUSY' },
      });
    }

    uploads += 1;

    try {
      await new Promise((resolve, reject) => {
        parse(req, res, err => err ? reject(err) : resolve());
      });

      return await handler(req, res);
    } finally {
      uploads -= 1;
    }
  };

  router.post('/', upload(async (req, res) => {
    const details = validateReportDetails(req.body);
    if (!details.ok) {
      return res.status(400).json({
        error: { code: 'INVALID_REPORT', fields: details.errors },
      });
    }

    const bytes = await preparePhoto(req.body.photoBase64);
    if (!bytes) {
      return res.status(400).json({
        error: {
          code: 'INVALID_PHOTO',
          message: 'Use one JPEG or PNG up to 5 MB and 25 megapixels.',
        },
      });
    }

    const key = await storePhoto(root, bytes);
    const file = path.join(root, key);
    let saved;

    try {
      saved = await saveReportWithPhoto(database, req.auth.user.id, details.value, {
        objectKey: key,
        contentType: 'image/jpeg',
        sizeBytes: bytes.length,
      });
    } catch (err) {
      // An explicit SQL rejection rolled back the insert. If the connection
      // was lost, keep the file because the database may have committed.
      if (err.severity === 'ERROR') await fs.rm(file, { force: true });
      throw err;
    }

    if (!saved.ok) {
      await fs.rm(file, { force: true });
      return res.status(saved.status).json({ error: saved.error });
    }

    const url = '/api/reports/' + saved.reportId;

    return res.location(url).status(201).json({
      reportId: saved.reportId,
      imageId: saved.imageId,
      photoUrl: url + '/photo',
    });
  }));

  router.put('/:id/photo', upload(async (req, res) => {
    const id = req.params.id;
    if (req.auth.user.appRole !== 'member') return res.sendStatus(403);
    if (id.length !== 36 || !validId.test(id)) return res.sendStatus(404);
    const version = req.body?.version;
    if (!Number.isSafeInteger(version) || version < 0) {
      return res.status(400).json({error: {code: 'INVALID_VERSION', message: 'Reopen the report to replace its photo.'}});
    }
    const bytes = await preparePhoto(req.body?.photoBase64);
    if (!bytes) return res.status(400).json({error: {code: 'INVALID_PHOTO', message: 'Use a JPEG or PNG up to 5 MB and 25 megapixels.'}});

    const client = await database.connect();
    let key, oldKey, commitStarted = false, releaseError;
    try {
      await client.query('BEGIN');
      // All review decisions and corrections take this same lock first.
      const report = await client.query(`SELECT status FROM public.listings
        WHERE id = $1::uuid AND creator_id = $2::uuid FOR UPDATE`, [id, req.auth.user.id]);
      if (!report.rows.length) {
        await client.query('ROLLBACK');
        return res.sendStatus(404);
      }
      const state = await client.query(`SELECT m.hidden, m.revision,
        (SELECT i.object_key FROM public.listing_images i WHERE i.listing_id = m.report_id AND i.sort_order = 1) AS previous
        FROM public.report_moderation m WHERE m.report_id = $1`, [id]);
      if (report.rows[0].status !== 'active' || !state.rows[0]?.hidden || String(state.rows[0].revision) !== String(version)) {
        await client.query('ROLLBACK');
        return res.status(409).json({error: {code: 'PHOTO_CHANGED', message: 'Reopen this report to see the latest decision and photo.'}});
      }
      oldKey = state.rows[0].previous;
      key = await storePhoto(root, bytes);
      await client.query(`INSERT INTO public.listing_images (listing_id, object_key, content_type, size_bytes, sort_order)
        VALUES ($1, $2, 'image/jpeg', $3, 1) ON CONFLICT (listing_id, sort_order) DO UPDATE
        SET object_key = EXCLUDED.object_key, content_type = EXCLUDED.content_type, size_bytes = EXCLUDED.size_bytes`,
        [id, key, bytes.length]);
      await client.query('UPDATE public.report_moderation SET revision = revision + 1 WHERE report_id = $1', [id]);
      commitStarted = true;
      await client.query('COMMIT');
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { releaseError = rollbackError; }
      // A lost connection during COMMIT can have an unknown outcome.
      if (key && (!commitStarted || error.severity === 'ERROR')) await fs.rm(path.join(root, key), {force: true});
      throw error;
    } finally {
      client.release(releaseError);
    }
    if (isLocalKey(oldKey)) {
      await fs.rm(path.join(root, oldKey), {force: true}).catch(() => console.warn('Could not remove a superseded report photo.'));
    }
    res.status(204).end();
  }));

  router.get('/:id/photo', photoReader(database, root, false));
  return router;
}

module.exports = { createReportPhotos, createReviewPhotoHandler };