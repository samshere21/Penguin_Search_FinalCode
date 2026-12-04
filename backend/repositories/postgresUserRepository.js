const { randomUUID } = require('node:crypto');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COLUMNS = `u.id, c.email, u.display_name, c.password_hash,
  u.app_role, u.account_status, c.verified_at, u.created_at`;

function isUuid(id) {
  return typeof id === 'string' && id.length === 36 && UUID.test(id);
}

function timestamp(value) {
  return value instanceof Date ? value.toISOString() : value;
}

// Internal records include password hashes.
// Never send these objects directly in an API response.
function mapUser(row) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    appRole: row.app_role,
    accountStatus: row.account_status,
    emailVerified: row.verified_at != null,
    verifiedAt: timestamp(row.verified_at) ?? null,
    createdAt: timestamp(row.created_at),
  };
}

function createPostgresUserRepository(
  database,
  { createSubject = () => `local:${randomUUID()}` } = {},
) {
  async function findByEmail(email, { forLogin = false } = {}) {
    if (typeof email !== 'string' || email.trim() === '') {
      return null;
    }

    const adminColumn = forLogin ? `, (
      SELECT a.password_hash FROM public.administrator_credentials a
      WHERE a.user_id = u.id AND u.app_role = 'moderator'
    ) AS administrator_password_hash` : '';
    const result = await database.query(
      `SELECT ${COLUMNS}${adminColumn}
       FROM public.app_users u
       JOIN public.user_credentials c ON c.user_id = u.id
       WHERE c.email = $1`,
      [email.trim().toLowerCase()],
    );

    if (!result.rows.length) return null;
    const user = mapUser(result.rows[0]);
    if (forLogin) user.administratorPasswordHash = result.rows[0].administrator_password_hash;
    return user;
  }

  async function findById(id) {
    if (!isUuid(id)) {
      return null;
    }

    const result = await database.query(
      `SELECT ${COLUMNS}
       FROM public.app_users u
       JOIN public.user_credentials c ON c.user_id = u.id
       WHERE u.id = $1::uuid`,
      [id],
    );

    return result.rows.length ? mapUser(result.rows[0]) : null;
  }

  async function createUserIfAbsent({ email, displayName, passwordHash }) {
    try {
      // Both inserts form one statement.
      // If either insert fails, neither record is saved.
      const result = await database.query(
        `WITH new_user AS (
           INSERT INTO public.app_users (auth_subject, display_name)
           SELECT $1, $2
           WHERE NOT EXISTS (
             SELECT 1 FROM public.user_credentials WHERE email = $3
           )
           RETURNING *
         ), new_credentials AS (
           INSERT INTO public.user_credentials (user_id, email, password_hash)
           SELECT id, $3, $4 FROM new_user
           RETURNING *
         )
         SELECT ${COLUMNS}
         FROM new_user u
         JOIN new_credentials c ON c.user_id = u.id`,
        [
          createSubject(),
          displayName,
          email.trim().toLowerCase(),
          passwordHash,
        ],
      );

      return result.rows.length ? mapUser(result.rows[0]) : null;
    } catch (error) {
      // Handles two requests trying to register the same email.
      if (
        error.code === '23505' &&
        error.constraint === 'user_credentials_email_key'
      ) {
        return null;
      }

      throw error;
    }
  }

  // Trusted backend only:
  // verify the email token before calling this method.
  async function completeEmailVerification(id, passwordHash) {
    if (!isUuid(id)) {
      return false;
    }

    if (typeof passwordHash !== 'string' || passwordHash.length === 0) {
      throw new TypeError('A password hash is required.');
    }

    const result = await database.query(
      `UPDATE public.user_credentials c
       SET password_hash = $2, verified_at = clock_timestamp()
       FROM public.app_users u
       WHERE c.user_id = $1::uuid
         AND u.id = c.user_id
         AND u.account_status = 'active'
         AND c.verified_at IS NULL
       RETURNING c.user_id`,
      [id, passwordHash],
    );

    return result.rows.length === 1;
  }

  return {
    findByEmail,
    findById,
    createUserIfAbsent,
    completeEmailVerification,
  };
}

module.exports = {
  createPostgresUserRepository,
  mapUser,
};