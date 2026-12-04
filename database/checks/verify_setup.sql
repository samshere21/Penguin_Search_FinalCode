-- Read-only checks. Run as postgres after migrations 001-008.
DO $verify$
DECLARE
    v_name text;
    v_function record;
    v_proc record;
    v_column record;
    v_count integer;
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;

    FOREACH v_name IN ARRAY ARRAY['app_users','listings','listing_images','claims'] LOOP
        IF to_regclass('public.' || v_name) IS NULL THEN
            RAISE EXCEPTION 'Missing table: %', v_name;
        END IF;
        IF NOT has_table_privilege('penguin_app', 'public.' || v_name, 'SELECT') THEN
            RAISE EXCEPTION 'Missing backend SELECT privilege: %', v_name;
        END IF;
    END LOOP;

    IF NOT has_database_privilege('penguin_app', current_database(), 'CONNECT')
       OR NOT has_schema_privilege('penguin_app', 'public', 'USAGE')
       OR has_schema_privilege('penguin_app', 'public', 'CREATE') THEN
        RAISE EXCEPTION 'Unexpected backend database/schema privileges.';
    END IF;

    FOR v_function IN SELECT * FROM (VALUES
        ('public.review_claim(uuid,uuid,text)', 'penguin_claim_reviewer'),
        ('public.confirm_return(uuid,uuid)', 'penguin_return_confirmer')
    ) AS f(signature, owner_name) LOOP
        SELECT * INTO v_proc FROM pg_proc
        WHERE oid = to_regprocedure(v_function.signature);
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Missing function: %', v_function.signature;
        END IF;
        IF pg_get_userbyid(v_proc.proowner) <> v_function.owner_name
           OR NOT v_proc.prosecdef
           OR NOT COALESCE(v_proc.proconfig @> ARRAY['search_path=pg_catalog, pg_temp'], false)
           OR NOT has_function_privilege('penguin_app', v_proc.oid, 'EXECUTE') THEN
            RAISE EXCEPTION 'Unexpected function owner/settings/permissions: %', v_function.signature;
        END IF;
        IF EXISTS (
            SELECT 1 FROM aclexplode(COALESCE(v_proc.proacl, acldefault('f', v_proc.proowner)))
            WHERE grantee = 0 AND privilege_type = 'EXECUTE'
        ) THEN
            RAISE EXCEPTION 'PUBLIC must not execute %', v_function.signature;
        END IF;
        IF pg_has_role('penguin_app', v_function.owner_name, 'MEMBER') THEN
            RAISE EXCEPTION 'Backend must not assume function-owner role.';
        END IF;
    END LOOP;

    FOR v_column IN SELECT * FROM (VALUES
        ('app_users','app_role'), ('app_users','account_status'),
        ('claims','status'), ('claims','reviewed_by'), ('claims','reviewed_at'),
        ('claims','finder_confirmed_at'), ('claims','claimant_confirmed_at'),
        ('listings','status'), ('listings','resolved_at')
    ) AS c(table_name, column_name) LOOP
        IF has_column_privilege('penguin_app', 'public.' || v_column.table_name,
                                v_column.column_name, 'UPDATE') THEN
            RAISE EXCEPTION 'Unexpected direct UPDATE on %.%',
                v_column.table_name, v_column.column_name;
        END IF;
    END LOOP;

    SELECT count(*) INTO v_count
    FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_namespace ns ON ns.oid = idx.relnamespace
    WHERE ns.nspname = 'public' AND i.indisvalid AND i.indisready
      AND idx.relname IN ('listings_active_created_idx','listings_creator_idx','claims_claimant_idx');
    IF v_count <> 3 THEN
        RAISE EXCEPTION 'Expected all 3 new indexes to be ready and valid.';
    END IF;

    SELECT count(*) INTO v_count FROM pg_constraint
    WHERE conrelid IN ('public.app_users'::regclass, 'public.listings'::regclass)
      AND contype = 'c' AND convalidated AND conname IN (
        'app_users_display_name_nonblank_check','app_users_auth_subject_nonblank_check',
        'listings_title_nonblank_check','listings_description_nonblank_check');
    IF v_count <> 4 THEN
        RAISE EXCEPTION 'Expected all 4 nonblank constraints to be validated.';
    END IF;

    RAISE NOTICE 'PASS: tables, function security, backend permissions, indexes and validation constraints verified.';
END;
$verify$;

SELECT current_database() AS database_name,
       current_setting('server_version') AS postgres_version,
       (SELECT count(*) FROM public.app_users) AS users_count,
       (SELECT count(*) FROM public.listings) AS listings_count,
       (SELECT count(*) FROM public.listing_images) AS images_count,
       (SELECT count(*) FROM public.claims) AS claims_count;

SELECT tablename, indexname FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('app_users','listings','listing_images','claims')
ORDER BY tablename, indexname;
