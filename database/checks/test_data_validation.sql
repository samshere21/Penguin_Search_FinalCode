-- Run this whole file as postgres in penguin_search_setup_check after 008.
-- Temporary records are rolled back automatically; no separate COMMIT is needed.
DO $test$
DECLARE
    v_user_id uuid := gen_random_uuid();
    v_listing_id uuid := gen_random_uuid();
    v_case record;
    v_constraint text;
    v_passed integer := 0;
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;
    BEGIN
        INSERT INTO public.app_users (id, auth_subject, display_name)
        VALUES (v_user_id, 'validation-test:' || v_user_id::text, 'Validation Test User');
        INSERT INTO public.listings (id, creator_id, type, title, description)
        VALUES (v_listing_id, v_user_id, 'found', 'Validation test item', 'A valid test description.');

        FOR v_case IN
            SELECT * FROM (VALUES
                ('app_users', 'display_name', '', 'app_users_display_name_nonblank_check'),
                ('app_users', 'auth_subject', '   ', 'app_users_auth_subject_nonblank_check'),
                ('listings', 'title', E'\t\n', 'listings_title_nonblank_check'),
                ('listings', 'description', E' \t\n ', 'listings_description_nonblank_check')
            ) AS cases (table_name, column_name, bad_value, expected_constraint)
        LOOP
            BEGIN
                EXECUTE format('UPDATE public.%I SET %I = $1 WHERE id = $2',
                               v_case.table_name, v_case.column_name)
                USING v_case.bad_value,
                    CASE WHEN v_case.table_name = 'app_users' THEN v_user_id ELSE v_listing_id END;
                RAISE EXCEPTION 'FAIL: %.% accepted an invalid value.',
                    v_case.table_name, v_case.column_name;
            EXCEPTION WHEN check_violation THEN
                GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
                IF v_constraint IS DISTINCT FROM v_case.expected_constraint THEN
                    RAISE EXCEPTION 'FAIL: unexpected constraint: %', v_constraint;
                END IF;
                v_passed := v_passed + 1;
            END;
        END LOOP;
        RAISE EXCEPTION USING ERRCODE = 'ZX001', MESSAGE = 'Rollback test records';
    EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
    END;

    IF v_passed <> 4 THEN
        RAISE EXCEPTION 'FAIL: only % checks passed.', v_passed;
    END IF;
    IF EXISTS (SELECT 1 FROM public.app_users WHERE id = v_user_id)
       OR EXISTS (SELECT 1 FROM public.listings WHERE id = v_listing_id) THEN
        RAISE EXCEPTION 'FAIL: test records remain.';
    END IF;
    RAISE NOTICE 'PASS: all 4 invalid values rejected by the expected constraints; test records rolled back.';
END;
$test$;
