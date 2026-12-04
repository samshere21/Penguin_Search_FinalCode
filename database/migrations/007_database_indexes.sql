BEGIN;

DO $$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS listings_active_created_idx
ON public.listings (created_at DESC, id)
WHERE status = 'active';

CREATE INDEX IF NOT EXISTS listings_creator_idx
ON public.listings (creator_id);

CREATE INDEX IF NOT EXISTS claims_claimant_idx
ON public.claims (claimant_id);

COMMIT;
