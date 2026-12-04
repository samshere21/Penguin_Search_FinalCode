-- Setup copy: run once in numbered order.
BEGIN;
DO $$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;
END;
$$;

-- Prevent ordinary accounts from creating objects
-- in the public schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- Remove any table access granted to every account.
REVOKE ALL ON TABLE public.app_users, public.listings
FROM PUBLIC;

-- Let the backend connect and use the schema.
GRANT CONNECT ON DATABASE penguin_search_setup_check
TO penguin_app;

GRANT USAGE ON SCHEMA public
TO penguin_app;

-- Let the backend read these two tables.
GRANT SELECT ON public.app_users, public.listings
TO penguin_app;

-- New users receive the default member role.
GRANT INSERT (auth_subject, display_name)
ON public.app_users TO penguin_app;

-- Ordinary profile edits can change only the display name.
GRANT UPDATE (display_name)
ON public.app_users TO penguin_app;

-- Allow creation of listings using these fields.
GRANT INSERT (creator_id, type, title, description)
ON public.listings TO penguin_app;

-- Allow editing listing text.
GRANT UPDATE (title, description)
ON public.listings TO penguin_app;
COMMIT;
