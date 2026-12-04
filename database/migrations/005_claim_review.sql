-- Setup copy: run after 00_bootstrap_roles.sql and earlier migrations.
BEGIN;

DO $$
BEGIN
    IF current_database() <> 'penguin_search_setup_check'
       OR current_user <> 'postgres' THEN
        RAISE EXCEPTION
            'Open penguin_search_setup_check using postgres before running this file.';
    END IF;
END;
$$;

-- Record who made a decision and when it was made.
ALTER TABLE public.claims
    ADD COLUMN reviewed_by UUID REFERENCES public.app_users(id),
    ADD COLUMN reviewed_at TIMESTAMPTZ,
    ADD CONSTRAINT claims_review_metadata_check CHECK (
        (
            status IN ('approved', 'rejected')
            AND reviewed_by IS NOT NULL
            AND reviewed_at IS NOT NULL
        )
        OR
        (
            status IN ('pending', 'cancelled')
            AND reviewed_by IS NULL
            AND reviewed_at IS NULL
        )
    );

-- This internal database role cannot log in. It owns the function below.
-- Do not grant membership in this role to penguin_app or to app users.
-- Roles are shared across databases on this server.
-- Reuse the existing restricted role without changing its attributes.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_roles
        WHERE rolname = 'penguin_claim_reviewer'
          AND NOT rolcanlogin AND NOT rolsuper
          AND NOT rolcreatedb AND NOT rolcreaterole
          AND NOT rolreplication AND NOT rolbypassrls
    ) THEN
        RAISE EXCEPTION
            'The existing penguin_claim_reviewer role is missing or has unexpected privileges.';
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

    IF pg_has_role('penguin_app', 'penguin_claim_reviewer', 'MEMBER') THEN
        RAISE EXCEPTION
            'penguin_app must not be a member of penguin_claim_reviewer.';
    END IF;
END;
$$;

GRANT USAGE ON SCHEMA public TO penguin_claim_reviewer;

GRANT SELECT ON public.app_users, public.listings, public.claims
TO penguin_claim_reviewer;

GRANT UPDATE (status, reviewed_by, reviewed_at)
ON public.claims TO penguin_claim_reviewer;

-- PostgreSQL requires UPDATE on at least one column for FOR UPDATE locks.
-- This function locks listings but does not change their titles or statuses.
GRANT UPDATE (title)
ON public.listings TO penguin_claim_reviewer;

-- This is a trusted-backend interface, NOT an authentication mechanism.
-- The backend must obtain p_reviewer_id from the verified login identity.
-- Never take p_reviewer_id from a user-editable request field.
CREATE FUNCTION public.review_claim(
    p_claim_id UUID,
    p_reviewer_id UUID,
    p_decision TEXT
)
RETURNS public.claims
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_listing_id UUID;
    v_listing public.listings%ROWTYPE;
    v_claim public.claims%ROWTYPE;
BEGIN
    IF p_claim_id IS NULL OR p_reviewer_id IS NULL THEN
        RAISE EXCEPTION 'Claim ID and reviewer ID are required.';
    END IF;

    IF p_decision IS NULL
       OR p_decision NOT IN ('approved', 'rejected') THEN
        RAISE EXCEPTION 'The decision must be approved or rejected.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.app_users
        WHERE id = p_reviewer_id AND account_status = 'active'
    ) THEN
        RAISE EXCEPTION 'The reviewer account is not active.'
            USING ERRCODE = '42501';
    END IF;

    SELECT listing_id INTO v_listing_id
    FROM public.claims
    WHERE id = p_claim_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Claim not found.';
    END IF;

    -- Always lock the listing before its claim, matching claim submission.
    -- Decisions on the same listing therefore wait for one another.
    SELECT * INTO v_listing
    FROM public.listings
    WHERE id = v_listing_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Listing not found.';
    END IF;

    IF v_listing.creator_id IS DISTINCT FROM p_reviewer_id THEN
        RAISE EXCEPTION 'Only the listing creator can review this claim.'
            USING ERRCODE = '42501';
    END IF;

    IF v_listing.type <> 'found' OR v_listing.status <> 'active' THEN
        RAISE EXCEPTION 'Only active found listings can have claims reviewed.';
    END IF;

    SELECT * INTO v_claim
    FROM public.claims
    WHERE id = p_claim_id AND listing_id = v_listing_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Claim changed or was removed; refresh and try again.';
    END IF;

    IF v_claim.status <> 'pending' THEN
        RAISE EXCEPTION 'Only pending claims can be reviewed.';
    END IF;

    IF p_decision = 'approved' THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.app_users
            WHERE id = v_claim.claimant_id AND account_status = 'active'
        ) THEN
            RAISE EXCEPTION 'The claimant account is not active.';
        END IF;

        IF EXISTS (
            SELECT 1 FROM public.claims
            WHERE listing_id = v_listing_id AND status = 'approved'
        ) THEN
            RAISE EXCEPTION 'Another claim is already approved for this listing.';
        END IF;
    END IF;

    UPDATE public.claims
    SET status = p_decision,
        reviewed_by = p_reviewer_id,
        reviewed_at = clock_timestamp()
    WHERE id = p_claim_id
    RETURNING * INTO v_claim;

    RETURN v_claim;
END;
$$;

-- Run with a restricted, non-login owner's permissions, not postgres's.
ALTER FUNCTION public.review_claim(UUID, UUID, TEXT)
OWNER TO penguin_claim_reviewer;

-- Create and restrict the function in the same transaction.
REVOKE ALL ON FUNCTION public.review_claim(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.review_claim(UUID, UUID, TEXT)
TO penguin_app;

-- Changes to these fields must go through the function.
REVOKE UPDATE ON public.claims FROM penguin_app;
REVOKE UPDATE (status, reviewed_by, reviewed_at)
ON public.claims FROM penguin_app;

COMMIT;

-- This migration intentionally leaves listings active after approval.
-- Returning an item and marking its listing resolved is a separate operation.
-- Other pending claims are preserved. The existing submission trigger still
-- permits new claims on active found listings, including an approved listing.
-- The unique index from migration 004 still allows at most one approved claim.
