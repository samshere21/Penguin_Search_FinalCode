-- Setup copy: run after 00_bootstrap_roles.sql and earlier migrations.
BEGIN;

DO $$
BEGIN
    IF current_database() <> 'penguin_search_setup_check'
       OR current_user <> 'postgres' THEN
        RAISE EXCEPTION 'Run this file as postgres in penguin_search_setup_check.';
    END IF;
    IF to_regprocedure('public.review_claim(uuid,uuid,text)') IS NULL THEN
        RAISE EXCEPTION 'Install 005_claim_review.sql first.';
    END IF;
END;
$$;

ALTER TABLE public.claims
    ADD COLUMN finder_confirmed_at TIMESTAMPTZ,
    ADD COLUMN claimant_confirmed_at TIMESTAMPTZ,
    ADD CONSTRAINT claims_confirmation_requires_approval CHECK (
        status = 'approved'
        OR (finder_confirmed_at IS NULL AND claimant_confirmed_at IS NULL)
    );

ALTER TABLE public.listings
    ADD COLUMN resolved_at TIMESTAMPTZ;

-- Roles are shared across databases on this PostgreSQL server.
-- Reuse and validate existing roles; do not change their attributes.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_roles
        WHERE rolname = 'penguin_return_confirmer'
          AND NOT rolcanlogin AND NOT rolsuper
          AND NOT rolcreatedb AND NOT rolcreaterole
          AND NOT rolreplication AND NOT rolbypassrls
    ) THEN
        RAISE EXCEPTION
            'The existing penguin_return_confirmer role is missing or has unexpected privileges.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_roles
        WHERE rolname = 'penguin_app'
          AND rolcanlogin AND NOT rolsuper
          AND NOT rolcreatedb AND NOT rolcreaterole
          AND NOT rolreplication AND NOT rolbypassrls
    ) THEN
        RAISE EXCEPTION
            'The existing penguin_app role is missing or has unexpected privileges.';
    END IF;

    IF pg_has_role('penguin_app', 'penguin_return_confirmer', 'MEMBER') THEN
        RAISE EXCEPTION
            'penguin_app must not be a member of penguin_return_confirmer.';
    END IF;
END;
$$;

GRANT USAGE ON SCHEMA public TO penguin_return_confirmer;
GRANT SELECT ON public.app_users, public.listings, public.claims
TO penguin_return_confirmer;
GRANT UPDATE (finder_confirmed_at, claimant_confirmed_at)
ON public.claims TO penguin_return_confirmer;
GRANT UPDATE (status, resolved_at)
ON public.listings TO penguin_return_confirmer;

-- Only the trusted backend calls this function.
-- p_actor_id MUST come from the verified login, never a client-supplied ID.
-- Database credentials stay on the backend, never in the mobile app.
CREATE FUNCTION public.confirm_return(p_claim_id UUID, p_actor_id UUID)
RETURNS TABLE (
    claim_id UUID,
    listing_status TEXT,
    finder_confirmed_at TIMESTAMPTZ,
    claimant_confirmed_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_listing_id UUID;
    v_listing public.listings%ROWTYPE;
    v_claim public.claims%ROWTYPE;
BEGIN
    IF p_claim_id IS NULL OR p_actor_id IS NULL THEN
        RAISE EXCEPTION 'Claim ID and user ID are required.'
            USING ERRCODE = '22004';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.app_users AS u
        WHERE u.id = p_actor_id AND u.account_status = 'active'
    ) THEN
        RAISE EXCEPTION 'The confirming account is not active.'
            USING ERRCODE = '42501';
    END IF;

    SELECT c.listing_id INTO v_listing_id
    FROM public.claims AS c WHERE c.id = p_claim_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Claim not found.' USING ERRCODE = 'P0002';
    END IF;

    -- Match submission/review lock order: listing first, then claim.
    SELECT l.* INTO v_listing
    FROM public.listings AS l WHERE l.id = v_listing_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Listing not found.' USING ERRCODE = 'P0002';
    END IF;

    SELECT c.* INTO v_claim
    FROM public.claims AS c
    WHERE c.id = p_claim_id AND c.listing_id = v_listing_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Claim changed or was removed; refresh and try again.';
    END IF;

    IF p_actor_id <> v_listing.creator_id
       AND p_actor_id <> v_claim.claimant_id THEN
        RAISE EXCEPTION 'Only the finder or approved claimant can confirm return.'
            USING ERRCODE = '42501';
    END IF;

    IF v_listing.type <> 'found' OR v_claim.status <> 'approved'
       OR v_listing.creator_id = v_claim.claimant_id THEN
        RAISE EXCEPTION 'Return confirmation requires an approved claim on a found listing.'
            USING ERRCODE = '23514';
    END IF;

    IF v_listing.status NOT IN ('active', 'resolved') THEN
        RAISE EXCEPTION 'This listing is not available for return confirmation.'
            USING ERRCODE = '23514';
    END IF;

    -- Successful retries after completion return the existing confirmation.
    IF v_listing.status = 'resolved' THEN
        IF v_claim.finder_confirmed_at IS NULL
           OR v_claim.claimant_confirmed_at IS NULL
           OR v_listing.resolved_at IS NULL THEN
            RAISE EXCEPTION 'This listing was resolved outside this confirmation workflow.'
                USING ERRCODE = '23514';
        END IF;
        RETURN QUERY SELECT v_claim.id, v_listing.status,
            v_claim.finder_confirmed_at, v_claim.claimant_confirmed_at;
        RETURN;
    END IF;

    IF p_actor_id = v_listing.creator_id THEN
        IF v_claim.finder_confirmed_at IS NULL THEN
            UPDATE public.claims AS c
            SET finder_confirmed_at = clock_timestamp()
            WHERE c.id = p_claim_id
            RETURNING c.* INTO v_claim;
        END IF;
    ELSE
        IF v_claim.claimant_confirmed_at IS NULL THEN
            UPDATE public.claims AS c
            SET claimant_confirmed_at = clock_timestamp()
            WHERE c.id = p_claim_id
            RETURNING c.* INTO v_claim;
        END IF;
    END IF;

    -- Both writes happen in the caller's transaction: all succeed or none do.
    IF v_claim.finder_confirmed_at IS NOT NULL
       AND v_claim.claimant_confirmed_at IS NOT NULL THEN
        UPDATE public.listings AS l
        SET status = 'resolved', resolved_at = clock_timestamp()
        WHERE l.id = v_listing_id
        RETURNING l.* INTO v_listing;
    END IF;

    RETURN QUERY SELECT v_claim.id, v_listing.status,
        v_claim.finder_confirmed_at, v_claim.claimant_confirmed_at;
END;
$$;

ALTER FUNCTION public.confirm_return(UUID, UUID)
OWNER TO penguin_return_confirmer;
REVOKE ALL ON FUNCTION public.confirm_return(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_return(UUID, UUID) TO penguin_app;

REVOKE INSERT (finder_confirmed_at, claimant_confirmed_at),
       UPDATE (finder_confirmed_at, claimant_confirmed_at)
ON public.claims FROM penguin_app;
REVOKE INSERT (resolved_at), UPDATE (status, resolved_at)
ON public.listings FROM penguin_app;

-- Behavioral tests are in checks/test_return_confirmation.sql.
COMMIT;
