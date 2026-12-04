function validDigest(value) {
  return (
    typeof value === 'string' &&
    value.length === 64 &&
    !/[^0-9a-f]/.test(value)
  );
}

function mapSession(row) {
  return {
    user: {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      appRole: row.session_role,
    },
    expiresAt: new Date(row.expires_at).toISOString(),
  };
}

function createPostgresSessionRepository(pool) {
  async function createForUser({
    userId,
    expectedPasswordHash,
    expectedAdministratorPasswordHash,
    sessionRole = 'member',
    tokenHash,
  }) {
    if (
      !validDigest(tokenHash) ||
      !['member', 'moderator'].includes(sessionRole) ||
      (sessionRole === 'moderator' &&
        (typeof expectedAdministratorPasswordHash !== 'string' || !expectedAdministratorPasswordHash)) ||
      typeof expectedPasswordHash !== 'string' ||
      expectedPasswordHash.length === 0 ||
      typeof userId !== 'string' ||
      userId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)
    ) {
      throw new TypeError('Invalid session creation details.');
    }

    const client = await pool.connect();
    let releaseError;

    try {
      await client.query('BEGIN');

      // Same lock order as verification: user, then credentials.
      const users = await client.query(
        `SELECT id, display_name, app_role
         FROM public.app_users
         WHERE id = $1::uuid
           AND account_status = 'active'
         FOR UPDATE`,
        [userId],
      );

      const user = users.rows[0];
      const moderator = sessionRole === 'moderator';
      // The operator holds the same app_users row lock when changing enrollment
      // or rotating an administrator password.
      const adminCheck = moderator ? `AND EXISTS (
        SELECT 1 FROM public.administrator_credentials a
        WHERE a.user_id = c.user_id AND a.password_hash = $3
      )` : '';
      const values = [userId, expectedPasswordHash];
      if (moderator) values.push(expectedAdministratorPasswordHash);
      const credentials = user && (!moderator || user.app_role === 'moderator')
        ? await client.query(
          `SELECT c.email FROM public.user_credentials c
           WHERE c.user_id = $1::uuid
             AND c.verified_at IS NOT NULL
             AND c.password_hash = $2
             ${adminCheck}
           FOR UPDATE OF c`,
          values,
        )
        : { rows: [] };

      let result = null;

      if (credentials.rows.length) {
        const inserted = await client.query(
          `INSERT INTO public.auth_sessions (user_id, token_hash, session_role)
           VALUES ($1::uuid, $2, $3)
           RETURNING expires_at, session_role`,
          [userId, tokenHash, sessionRole],
        );

        result = mapSession({
          ...user,
          ...credentials.rows[0],
          ...inserted.rows[0],
        });
      }

      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        releaseError = rollbackError;
      }

      throw error;
    } finally {
      client.release(releaseError);
    }
  }

  async function findByTokenHash(tokenHash) {
    if (!validDigest(tokenHash)) return null;

    const result = await pool.query(
      `SELECT
         u.id,
         u.display_name,
         s.session_role,
         c.email,
         s.expires_at
       FROM public.auth_sessions s
       JOIN public.app_users u ON u.id = s.user_id
       JOIN public.user_credentials c ON c.user_id = s.user_id
       WHERE s.token_hash = $1
         AND s.expires_at > clock_timestamp()
         AND u.account_status = 'active'
         AND c.verified_at IS NOT NULL
         AND (s.session_role = 'member' OR (
           s.session_role = 'moderator' AND u.app_role = 'moderator' AND EXISTS (
             SELECT 1 FROM public.administrator_credentials a WHERE a.user_id = u.id
           )
         ))`,
      [tokenHash],
    );

    return result.rows.length
      ? mapSession(result.rows[0])
      : null;
  }

  async function revoke(tokenHash) {
    if (!validDigest(tokenHash)) return;

    await pool.query(
      'DELETE FROM public.auth_sessions WHERE token_hash = $1',
      [tokenHash],
    );
  }

  return {
    createForUser,
    findByTokenHash,
    revoke,
  };
}

module.exports = { createPostgresSessionRepository };