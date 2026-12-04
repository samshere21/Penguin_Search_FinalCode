-- 012: Lost-item finders can respond and confirm the actual return.
BEGIN;

CREATE OR REPLACE FUNCTION public.validate_claim_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    target_listing public.listings%ROWTYPE;
BEGIN
    SELECT *
    INTO target_listing
    FROM public.listings
    WHERE id = NEW.listing_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Listing does not exist.'
            USING ERRCODE = '23503';
    END IF;

    IF target_listing.type NOT IN ('found', 'lost') THEN
        RAISE EXCEPTION 'Only lost or found listings can receive responses.'
            USING ERRCODE = '23514';
    END IF;

    IF target_listing.status <> 'active' THEN
        RAISE EXCEPTION 'This listing is not active.'
            USING ERRCODE = '23514';
    END IF;

    IF target_listing.creator_id = NEW.claimant_id THEN
        RAISE EXCEPTION 'You cannot claim your own listing.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_claim(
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

    IF v_listing.type NOT IN ('found', 'lost') OR v_listing.status <> 'active' THEN
        RAISE EXCEPTION 'Only active listings can have claims reviewed.';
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

CREATE OR REPLACE FUNCTION public.confirm_return(p_claim_id UUID, p_actor_id UUID)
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

    IF v_listing.type NOT IN ('found', 'lost') OR v_claim.status <> 'approved'
       OR v_listing.creator_id = v_claim.claimant_id THEN
        RAISE EXCEPTION 'Return confirmation requires an approved response on a lost or found listing.'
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

    IF (v_listing.type = 'found' AND p_actor_id = v_listing.creator_id)
       OR (v_listing.type = 'lost' AND p_actor_id = v_claim.claimant_id) THEN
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

COMMIT;
