-- Setup copy: run once after 003.
BEGIN;
DO $$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;
END;
$$;


CREATE TABLE public.claims (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    listing_id UUID NOT NULL
        REFERENCES public.listings(id),

    claimant_id UUID NOT NULL
        REFERENCES public.app_users(id),

    evidence_text TEXT NOT NULL
        CHECK (
            length(trim(evidence_text)) BETWEEN 1 AND 2000
        ),

    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            status IN (
                'pending', 'approved', 'rejected', 'cancelled'
            )
        ),

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT claims_one_per_user_listing
        UNIQUE (listing_id, claimant_id)
);

-- At most one claim can be approved for each listing.
CREATE UNIQUE INDEX claims_one_approved_per_listing
ON public.claims (listing_id)
WHERE status = 'approved';

-- Check whether a listing can receive this claim.
CREATE FUNCTION public.validate_claim_insert()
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

    IF target_listing.type <> 'found' THEN
        RAISE EXCEPTION 'Only found listings can receive claims.'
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

CREATE TRIGGER claims_validate_before_insert
BEFORE INSERT ON public.claims
FOR EACH ROW
EXECUTE FUNCTION public.validate_claim_insert();

-- Limit access to the trusted backend account.
REVOKE ALL ON public.claims FROM PUBLIC;

REVOKE ALL
ON FUNCTION public.validate_claim_insert()
FROM PUBLIC;

GRANT EXECUTE
ON FUNCTION public.validate_claim_insert()
TO penguin_app;

GRANT SELECT
ON public.claims
TO penguin_app;

GRANT INSERT (listing_id, claimant_id, evidence_text)
ON public.claims
TO penguin_app;

COMMIT;
