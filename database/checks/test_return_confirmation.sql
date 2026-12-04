-- Run as postgres after all eight migrations. All test records roll back.
DO $$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;
END;
$$;

-- Automatic checks under the actual backend role.
-- The inner exception block is a subtransaction. ZX001 is raised only after
-- all checks pass, rolling back the test records AND the temporary role change.
-- Any other error propagates and aborts this migration.
DO $$
DECLARE
    v_finder UUID;
    v_claimant UUID;
    v_other UUID;
    v_listing UUID;
    v_claim UUID;
    v_result RECORD;
    v_first_time TIMESTAMPTZ;
    v_resolved_time TIMESTAMPTZ;
    v_tag TEXT := gen_random_uuid()::TEXT;
BEGIN
    BEGIN
        SET LOCAL ROLE penguin_app;

        INSERT INTO public.app_users (auth_subject, display_name)
        VALUES ('return-test-finder-' || v_tag, 'Return test finder')
        RETURNING id INTO v_finder;
        INSERT INTO public.app_users (auth_subject, display_name)
        VALUES ('return-test-claimant-' || v_tag, 'Return test claimant')
        RETURNING id INTO v_claimant;
        INSERT INTO public.app_users (auth_subject, display_name)
        VALUES ('return-test-other-' || v_tag, 'Return test other')
        RETURNING id INTO v_other;

        INSERT INTO public.listings (creator_id, type, title, description)
        VALUES (v_finder, 'found', 'Return confirmation self-test', 'Fictional test item.')
        RETURNING id INTO v_listing;
        INSERT INTO public.claims (listing_id, claimant_id, evidence_text)
        VALUES (v_listing, v_claimant, 'Fictional identifying detail.')
        RETURNING id INTO v_claim;

        BEGIN
            PERFORM * FROM public.confirm_return(v_claim, v_finder);
            RAISE EXCEPTION 'Self-test failed: pending claim accepted.'
                USING ERRCODE = 'XX000';
        EXCEPTION WHEN check_violation THEN NULL;
        END;

        PERFORM public.review_claim(v_claim, v_finder, 'approved');

        BEGIN
            PERFORM * FROM public.confirm_return(v_claim, v_other);
            RAISE EXCEPTION 'Self-test failed: unrelated user accepted.'
                USING ERRCODE = 'XX000';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;

        SELECT * INTO v_result FROM public.confirm_return(v_claim, v_finder);
        IF v_result.listing_status IS DISTINCT FROM 'active'
           OR v_result.finder_confirmed_at IS NULL
           OR v_result.claimant_confirmed_at IS NOT NULL THEN
            RAISE EXCEPTION 'Self-test failed: first confirmation.';
        END IF;
        v_first_time := v_result.finder_confirmed_at;

        SELECT * INTO v_result FROM public.confirm_return(v_claim, v_finder);
        IF v_result.finder_confirmed_at IS DISTINCT FROM v_first_time
           OR v_result.listing_status IS DISTINCT FROM 'active' THEN
            RAISE EXCEPTION 'Self-test failed: first-user retry.';
        END IF;

        SELECT * INTO v_result FROM public.confirm_return(v_claim, v_claimant);
        IF v_result.listing_status IS DISTINCT FROM 'resolved'
           OR v_result.finder_confirmed_at IS NULL
           OR v_result.claimant_confirmed_at IS NULL THEN
            RAISE EXCEPTION 'Self-test failed: second confirmation.';
        END IF;
        SELECT l.resolved_at INTO v_resolved_time
        FROM public.listings AS l WHERE l.id = v_listing;
        IF v_resolved_time IS NULL THEN
            RAISE EXCEPTION 'Self-test failed: missing resolution timestamp.';
        END IF;

        SELECT * INTO v_result FROM public.confirm_return(v_claim, v_claimant);
        IF v_result.listing_status IS DISTINCT FROM 'resolved'
           OR (SELECT l.resolved_at FROM public.listings AS l
               WHERE l.id = v_listing) IS DISTINCT FROM v_resolved_time THEN
            RAISE EXCEPTION 'Self-test failed: completed return retry.';
        END IF;

        -- Confirm the existing insert trigger refuses claims on resolved items.
        BEGIN
            INSERT INTO public.claims (listing_id, claimant_id, evidence_text)
            VALUES (v_listing, v_other, 'Fictional test claim.');
            RAISE EXCEPTION 'Self-test failed: resolved listing accepted a new claim.'
                USING ERRCODE = 'XX000';
        EXCEPTION WHEN check_violation THEN NULL;
        END;

        -- Either participant may be first.
        INSERT INTO public.listings (creator_id, type, title, description)
        VALUES (v_finder, 'found', 'Reverse confirmation self-test', 'Fictional test item.')
        RETURNING id INTO v_listing;
        INSERT INTO public.claims (listing_id, claimant_id, evidence_text)
        VALUES (v_listing, v_claimant, 'Fictional identifying detail.')
        RETURNING id INTO v_claim;
        PERFORM public.review_claim(v_claim, v_finder, 'approved');
        SELECT * INTO v_result FROM public.confirm_return(v_claim, v_claimant);
        IF v_result.listing_status IS DISTINCT FROM 'active'
           OR v_result.finder_confirmed_at IS NOT NULL
           OR v_result.claimant_confirmed_at IS NULL THEN
            RAISE EXCEPTION 'Self-test failed: claimant-first confirmation.';
        END IF;
        SELECT * INTO v_result FROM public.confirm_return(v_claim, v_finder);
        IF v_result.listing_status IS DISTINCT FROM 'resolved' THEN
            RAISE EXCEPTION 'Self-test failed: finder-second confirmation.';
        END IF;

        BEGIN
            UPDATE public.claims SET finder_confirmed_at = now() WHERE FALSE;
            RAISE EXCEPTION 'Self-test failed: direct confirmation update permitted.'
                USING ERRCODE = 'XX000';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
        BEGIN
            UPDATE public.listings SET status = 'resolved' WHERE FALSE;
            RAISE EXCEPTION 'Self-test failed: direct listing status update permitted.'
                USING ERRCODE = 'XX000';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;

        RAISE EXCEPTION 'Checks passed; discard temporary test records.'
            USING ERRCODE = 'ZX001';
    EXCEPTION WHEN SQLSTATE 'ZX001' THEN
        RAISE NOTICE 'PASS: return-confirmation checks passed; temporary test records removed.';
    END;
END;
$$;

