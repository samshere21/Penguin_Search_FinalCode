-- Setup copy: fresh penguin_search_setup_check database only.
BEGIN;

DO $$
BEGIN
    IF current_user <> 'postgres'
       OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION
            'Use postgres in penguin_search_setup_check.';
    END IF;

    IF to_regclass('public.app_users') IS NOT NULL
       OR to_regclass('public.listings') IS NOT NULL THEN
        RAISE EXCEPTION
            'Initial tables already exist. Do not rerun migration 001.';
    END IF;
END;
$$;

CREATE TABLE public.app_users (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    auth_subject TEXT NOT NULL,
    display_name VARCHAR(80) NOT NULL,
    app_role TEXT NOT NULL DEFAULT 'member',
    account_status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT app_users_pkey PRIMARY KEY (id),
    CONSTRAINT app_users_auth_subject_key UNIQUE (auth_subject),
    CONSTRAINT app_users_app_role_check
        CHECK (app_role IN ('member', 'moderator')),
    CONSTRAINT app_users_account_status_check
        CHECK (account_status IN ('active', 'suspended'))
);

CREATE TABLE public.listings (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    creator_id UUID NOT NULL,
    type TEXT NOT NULL,
    title VARCHAR(120) NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT listings_pkey PRIMARY KEY (id),
    CONSTRAINT listings_creator_id_fkey
        FOREIGN KEY (creator_id) REFERENCES public.app_users(id),
    CONSTRAINT listings_type_check
        CHECK (type IN ('lost', 'found')),
    CONSTRAINT listings_title_check
        CHECK (length(trim(title)) > 0),
    CONSTRAINT listings_status_check
        CHECK (status IN ('active', 'resolved', 'removed', 'deleted'))
);

-- PRIMARY KEY and UNIQUE constraints create the required indexes.
COMMIT;
