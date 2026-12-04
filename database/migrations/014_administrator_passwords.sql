-- Stop the pre-014 backend before upgrading its combined member/admin sessions.
BEGIN;

LOCK TABLE public.auth_sessions IN ACCESS EXCLUSIVE MODE;

DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT FROM pg_catalog.pg_attribute
        WHERE attrelid = 'public.auth_sessions'::regclass
          AND attname = 'session_role' AND NOT attisdropped
    ) THEN
        -- Old moderator sessions were issued for the ordinary password.
        DELETE FROM public.auth_sessions s USING public.app_users u
        WHERE s.user_id = u.id AND u.app_role = 'moderator';

        ALTER TABLE public.auth_sessions
            ADD COLUMN session_role TEXT NOT NULL DEFAULT 'member'
            CONSTRAINT auth_sessions_role_check CHECK (session_role IN ('member', 'moderator'));
    END IF;
END;
$migration$;

CREATE TABLE IF NOT EXISTS public.administrator_credentials (
    user_id UUID PRIMARY KEY REFERENCES public.user_credentials(user_id) ON DELETE CASCADE,
    password_hash TEXT NOT NULL
        CHECK (password_hash ~ '^scrypt[$]131072[$]8[$]1[$][0-9a-f]{32}[$][0-9a-f]{128}$')
);

REVOKE ALL ON public.administrator_credentials FROM PUBLIC, penguin_app;
GRANT SELECT ON public.administrator_credentials TO penguin_app;
GRANT INSERT (session_role) ON public.auth_sessions TO penguin_app;

COMMIT;
