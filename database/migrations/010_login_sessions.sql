BEGIN;

DO $guard$
BEGIN
    IF current_user <> 'postgres'
       OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;

    IF to_regclass('public.user_credentials') IS NULL THEN
        RAISE EXCEPTION 'Install migration 009 first.';
    END IF;

    IF to_regclass('public.auth_sessions') IS NOT NULL THEN
        RAISE EXCEPTION 'Session table already exists. Do not rerun 010.';
    END IF;
END;
$guard$;

CREATE TABLE public.auth_sessions (
    token_hash TEXT PRIMARY KEY,

    user_id UUID NOT NULL
        REFERENCES public.user_credentials(user_id) ON DELETE CASCADE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

    expires_at TIMESTAMPTZ NOT NULL
        DEFAULT (clock_timestamp() + interval '12 hours'),

    CONSTRAINT auth_sessions_hash_check CHECK (
        length(token_hash) = 64
        AND token_hash !~ '[^0-9a-f]'
    ),

    CONSTRAINT auth_sessions_expiry_check CHECK (
        expires_at > created_at
    )
);

CREATE INDEX auth_sessions_user_idx
ON public.auth_sessions (user_id);

CREATE INDEX auth_sessions_expiry_idx
ON public.auth_sessions (expires_at);

REVOKE ALL ON public.auth_sessions FROM PUBLIC;

GRANT SELECT, DELETE
ON public.auth_sessions TO penguin_app;

GRANT INSERT (token_hash, user_id)
ON public.auth_sessions TO penguin_app;

COMMIT;