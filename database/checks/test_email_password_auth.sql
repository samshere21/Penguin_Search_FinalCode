BEGIN;

DO $test$
DECLARE
    v_user UUID;
    v_other UUID;
    v_email TEXT;
    v_tag TEXT := replace(gen_random_uuid()::TEXT, '-', '');
    v_token_hash TEXT := replace(gen_random_uuid()::TEXT, '-', '')
                        || replace(gen_random_uuid()::TEXT, '-', '');
    v_consumed UUID;
    v_constraint TEXT;
BEGIN
    IF current_user <> 'postgres'
       OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;

    IF has_column_privilege(
           'penguin_app', 'public.user_credentials', 'email', 'UPDATE'
       )
       OR has_column_privilege(
           'penguin_app', 'public.user_credentials', 'user_id', 'UPDATE'
       )
       OR has_column_privilege(
           'penguin_app', 'public.user_credentials', 'verified_at', 'INSERT'
       )
       OR has_table_privilege(
           'penguin_app', 'public.user_credentials', 'DELETE'
       ) THEN
        RAISE EXCEPTION 'Unexpected credential permissions.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_class c,
             LATERAL aclexplode(
                 COALESCE(c.relacl, acldefault('r', c.relowner))
             ) a
        WHERE c.oid IN (
            'public.user_credentials'::regclass,
            'public.email_verification_tokens'::regclass
        )
          AND a.grantee = 0
    ) THEN
        RAISE EXCEPTION
            'Authentication tables must not grant PUBLIC access.';
    END IF;

    SET LOCAL ROLE penguin_app;

    INSERT INTO public.app_users (auth_subject, display_name)
    VALUES ('auth-test:' || v_tag, 'Authentication test')
    RETURNING id INTO v_user;

    INSERT INTO public.app_users (auth_subject, display_name)
    VALUES ('auth-test-other:' || v_tag, 'Other authentication test')
    RETURNING id INTO v_other;

    v_email := 'schema-' || v_tag || '@student.ysu.edu';

    -- Dummy hashes test storage only.
    -- Existing Node tests check real password hashing.
    INSERT INTO public.user_credentials (user_id, email, password_hash)
    VALUES (v_user, v_email, 'test-only-hash');

    IF (
        SELECT verified_at
        FROM public.user_credentials
        WHERE user_id = v_user
    ) IS NOT NULL THEN
        RAISE EXCEPTION 'New accounts must be unverified.';
    END IF;

    BEGIN
        INSERT INTO public.user_credentials (user_id, email, password_hash)
        VALUES (v_other, v_email, 'test-only-hash');

        RAISE EXCEPTION 'Duplicate email was accepted.';
    EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

        IF v_constraint <> 'user_credentials_email_key' THEN
            RAISE EXCEPTION 'Unexpected constraint: %', v_constraint;
        END IF;
    END;

    BEGIN
        INSERT INTO public.user_credentials (user_id, email, password_hash)
        VALUES (
            v_other,
            'schema-' || v_tag || '@example.com',
            'test-only-hash'
        );

        RAISE EXCEPTION 'External email was accepted.';
    EXCEPTION WHEN check_violation THEN
        GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

        IF v_constraint <> 'user_credentials_email_check' THEN
            RAISE EXCEPTION 'Unexpected constraint: %', v_constraint;
        END IF;
    END;

    INSERT INTO public.user_credentials (user_id, email, password_hash)
    VALUES (
        v_other,
        'schema-' || v_tag || '@ysu.edu',
        'test-only-hash'
    );

    BEGIN
        UPDATE public.user_credentials
        SET email = 'changed-' || v_tag || '@ysu.edu'
        WHERE user_id = v_user;

        RAISE EXCEPTION 'Direct email change was permitted.';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    INSERT INTO public.email_verification_tokens (
        user_id, token_hash, expires_at
    )
    VALUES (
        v_user,
        v_token_hash,
        clock_timestamp() + INTERVAL '30 minutes'
    );

    BEGIN
        INSERT INTO public.email_verification_tokens (
            user_id, token_hash, expires_at
        )
        VALUES (
            v_other,
            v_token_hash,
            clock_timestamp() + INTERVAL '30 minutes'
        );

        RAISE EXCEPTION 'Duplicate token digest was accepted.';
    EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

        IF v_constraint <> 'email_verification_tokens_hash_key' THEN
            RAISE EXCEPTION 'Unexpected constraint: %', v_constraint;
        END IF;
    END;

    DELETE FROM public.email_verification_tokens
    WHERE token_hash = v_token_hash
      AND expires_at > clock_timestamp()
    RETURNING user_id INTO v_consumed;

    IF v_consumed IS DISTINCT FROM v_user THEN
        RAISE EXCEPTION 'Token consumption returned the wrong account.';
    END IF;

    DELETE FROM public.email_verification_tokens
    WHERE token_hash = v_token_hash
    RETURNING user_id INTO v_consumed;

    IF FOUND THEN
        RAISE EXCEPTION 'A consumed token was reused.';
    END IF;

    BEGIN
        INSERT INTO public.email_verification_tokens (
            user_id, token_hash, expires_at
        )
        VALUES (
            v_user,
            'bad',
            clock_timestamp() + INTERVAL '30 minutes'
        );

        RAISE EXCEPTION 'Malformed token digest was accepted.';
    EXCEPTION WHEN check_violation THEN
        GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

        IF v_constraint <> 'email_verification_tokens_hash_check' THEN
            RAISE EXCEPTION 'Unexpected constraint: %', v_constraint;
        END IF;
    END;

    BEGIN
        INSERT INTO public.email_verification_tokens (
            user_id, token_hash, expires_at
        )
        VALUES (
            v_user,
            v_token_hash,
            clock_timestamp() - INTERVAL '1 minute'
        );

        RAISE EXCEPTION 'Invalid expiry was accepted.';
    EXCEPTION WHEN check_violation THEN
        GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

        IF v_constraint <> 'email_verification_tokens_expiry_check' THEN
            RAISE EXCEPTION 'Unexpected constraint: %', v_constraint;
        END IF;
    END;

    UPDATE public.user_credentials
    SET password_hash = 'test-only-final-hash',
        verified_at = clock_timestamp()
    WHERE user_id = v_user
      AND verified_at IS NULL;

    IF NOT FOUND OR NOT EXISTS (
        SELECT 1
        FROM public.user_credentials
        WHERE user_id = v_user
          AND email = v_email
          AND password_hash = 'test-only-final-hash'
          AND verified_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Credential verification update failed.';
    END IF;
END;
$test$;

ROLLBACK;

DO $notice$
BEGIN
    RAISE NOTICE
        'PASS: authentication storage and permission checks passed; test records rolled back.';
END;
$notice$;