BEGIN;

DO $$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;
END;
$$;

ALTER TABLE public.app_users
    ADD CONSTRAINT app_users_display_name_nonblank_check
    CHECK (display_name ~ '[^[:space:]]'),
    ADD CONSTRAINT app_users_auth_subject_nonblank_check
    CHECK (auth_subject ~ '[^[:space:]]');

ALTER TABLE public.listings
    ADD CONSTRAINT listings_title_nonblank_check
    CHECK (title ~ '[^[:space:]]'),
    ADD CONSTRAINT listings_description_nonblank_check
    CHECK (description ~ '[^[:space:]]');

COMMIT;
