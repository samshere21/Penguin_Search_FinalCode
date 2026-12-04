-- Run once as postgres in penguin_search_setup_check, after 001-008.
BEGIN;

DO $guard$
BEGIN
    IF current_user <> 'postgres'
       OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;

    IF to_regclass('public.app_users') IS NULL THEN
        RAISE EXCEPTION 'Install the existing database migrations first.';
    END IF;

    IF to_regclass('public.user_credentials') IS NOT NULL
       OR to_regclass('public.email_verification_tokens') IS NOT NULL THEN
        RAISE EXCEPTION
            'Authentication tables already exist. Do not rerun 009.';
    END IF;
END;
$guard$;

CREATE TABLE public.user_credentials (
    user_id UUID PRIMARY KEY
        REFERENCES public.app_users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT user_credentials_email_key UNIQUE (email),

    CONSTRAINT user_credentials_email_check CHECK (
        email = lower(btrim(email))
        AND length(email) <= 254
        AND length(split_part(email, '@', 1)) BETWEEN 1 AND 64
        AND email ~ '^[^[:space:]@]+@[^[:space:]@]+$'
        AND split_part(email, '@', 2)
            IN ('student.ysu.edu', 'ysu.edu')
    ),

    CONSTRAINT user_credentials_hash_check CHECK (
        length(password_hash) BETWEEN 1 AND 1024
        AND password_hash !~ '[[:space:]]'
    )
);

-- Store the SHA-256 digest, never the emailed token itself.
-- Each account has at most one current verification token.
CREATE TABLE public.email_verification_tokens (
    user_id UUID PRIMARY KEY
        REFERENCES public.user_credentials(user_id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT email_verification_tokens_hash_key UNIQUE (token_hash),

    CONSTRAINT email_verification_tokens_hash_check CHECK (
        length(token_hash) = 64
        AND token_hash !~ '[^0-9a-f]'
    ),

    CONSTRAINT email_verification_tokens_expiry_check CHECK (
        expires_at > created_at
    )
);

CREATE INDEX email_verification_tokens_expiry_idx
ON public.email_verification_tokens (expires_at);

REVOKE ALL
ON public.user_credentials, public.email_verification_tokens
FROM PUBLIC;

GRANT SELECT
ON public.user_credentials, public.email_verification_tokens
TO penguin_app;

GRANT INSERT (user_id, email, password_hash)
ON public.user_credentials TO penguin_app;

-- Trusted backend only: verify the token before setting verified_at.
GRANT UPDATE (password_hash, verified_at)
ON public.user_credentials TO penguin_app;

GRANT INSERT (user_id, token_hash, expires_at)
ON public.email_verification_tokens TO penguin_app;

GRANT UPDATE (token_hash, created_at, expires_at)
ON public.email_verification_tokens TO penguin_app;

GRANT DELETE
ON public.email_verification_tokens TO penguin_app;

COMMIT;