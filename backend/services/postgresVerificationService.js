const { randomBytes, createHash } = require('node:crypto');

function validToken(token) {
  return (
    typeof token === 'string' &&
    token.length === 64 &&
    !/[^0-9a-f]/.test(token)
  );
}

function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

// Scope the short, human-readable code to its intended mailbox before using
// the same digest-at-rest and one-time-consumption path as other tokens.
function signupToken(email, code) {
  return digest(`penguin-search/signup/v1\0${email}\0${code}`);
}

function createPostgresVerificationService(pool) {
  async function transaction(work) {
    const client = await pool.connect();
    let releaseError;

    try {
      await client.query('BEGIN');

      const result = await work(client);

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

  // Always lock the user first, then credentials, then the token.
  async function lockEligibleAccount(client, userId) {
    const user = await client.query(
      `SELECT id FROM public.app_users
       WHERE id = $1::uuid AND account_status = 'active'
       FOR UPDATE`,
      [userId],
    );

    if (!user.rows.length) return false;

    const credentials = await client.query(
      `SELECT user_id FROM public.user_credentials
       WHERE user_id = $1::uuid AND verified_at IS NULL
       FOR UPDATE`,
      [userId],
    );

    return credentials.rows.length === 1;
  }

  async function issue(userId, signupEmail) {
    if (
      typeof userId !== 'string' ||
      userId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)
    ) {
      throw new TypeError('A valid user UUID is required.');
    }

    return transaction(async client => {
      if (!await lockEligibleAccount(client, userId)) {
        return null;
      }

      const code = signupEmail ? randomBytes(8).toString('hex') : null;
      const token = signupEmail ? signupToken(signupEmail, code) : randomBytes(32).toString('hex');
      const cooldown = signupEmail
        ? "WHERE email_verification_tokens.created_at <= clock_timestamp() - interval '1 minute'"
        : '';

      const result = await client.query(
        `INSERT INTO public.email_verification_tokens
           (user_id, token_hash, expires_at)
         VALUES (
           $1::uuid,
           $2,
           clock_timestamp() + interval '30 minutes'
         )
         ON CONFLICT (user_id) DO UPDATE SET
           token_hash = EXCLUDED.token_hash,
           created_at = clock_timestamp(),
           expires_at = clock_timestamp() + interval '30 minutes'
         ${cooldown}
         RETURNING expires_at`,
        [userId, digest(token)],
      );

      if (!result.rows.length) return null;

      // Internal email-delivery result.
      // Never log this token or expose it in signup responses.
      return {
        token: code ?? token,
        expiresAt: new Date(result.rows[0].expires_at).toISOString(),
      };
    });
  }

  async function complete(token, passwordHash, displayName) {
    if (!validToken(token)) return false;

    if (
      typeof passwordHash !== 'string' ||
      passwordHash.length === 0
    ) {
      throw new TypeError('A password hash is required.');
    }

    const tokenHash = digest(token);

    return transaction(async client => {
      const candidate = await client.query(
        `SELECT user_id FROM public.email_verification_tokens
         WHERE token_hash = $1
           AND expires_at > clock_timestamp()`,
        [tokenHash],
      );

      if (!candidate.rows.length) return false;

      const userId = candidate.rows[0].user_id;

      if (!await lockEligibleAccount(client, userId)) {
        return false;
      }

      // Recheck the exact token and expiry after acquiring account locks.
      const consumed = await client.query(
        `DELETE FROM public.email_verification_tokens
         WHERE user_id = $1::uuid
           AND token_hash = $2
           AND expires_at > clock_timestamp()
         RETURNING user_id`,
        [userId, tokenHash],
      );

      if (!consumed.rows.length) return false;

      const updated = await client.query(
        `UPDATE public.user_credentials
         SET password_hash = $2,
             verified_at = clock_timestamp()
         WHERE user_id = $1::uuid
           AND verified_at IS NULL
         RETURNING user_id`,
        [userId, passwordHash],
      );

      if (updated.rows.length !== 1) {
        throw new Error('Verification update did not complete.');
      }

      if (displayName !== undefined) {
        await client.query(
          'UPDATE public.app_users SET display_name = $2 WHERE id = $1::uuid',
          [userId, displayName],
        );
      }

      return true;
    });
  }

  return { issue, complete };
}

module.exports = {
  createPostgresVerificationService,
  validToken,
  signupToken,
};  