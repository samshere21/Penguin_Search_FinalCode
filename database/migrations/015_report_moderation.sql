BEGIN;

CREATE TABLE IF NOT EXISTS public.report_moderation (
    report_id uuid PRIMARY KEY REFERENCES public.listings(id),
    hidden boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    last_action text CHECK (last_action IN ('keep', 'hide', 'restore')),
    reason text CHECK (length(reason) BETWEEN 1 AND 300),
    CHECK (hidden = (last_action IS NOT DISTINCT FROM 'hide')),
    CHECK (NOT hidden OR reason IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS public.report_moderation_activity (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id uuid NOT NULL REFERENCES public.listings(id),
    actor_id uuid NOT NULL REFERENCES public.app_users(id),
    review_version text NOT NULL,
    actor_name text NOT NULL,
    title text NOT NULL,
    type text NOT NULL CHECK (type IN ('lost','found')),
    action text NOT NULL CHECK (action IN ('keep','hide','restore')),
    reason text CHECK (length(reason) BETWEEN 1 AND 300),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (report_id, review_version),
    CHECK (action <> 'hide' OR reason IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS public.report_flags (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id uuid NOT NULL REFERENCES public.listings(id),
    reporter_id uuid NOT NULL REFERENCES public.app_users(id),
    reason text NOT NULL CHECK (reason IN ('privacy','spam','inappropriate','other')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    decision_id uuid REFERENCES public.report_moderation_activity(id)
);
-- A student can submit the same pending flag from two devices. Remember both
-- request IDs so an acknowledged retry never starts a later review.
CREATE TABLE IF NOT EXISTS public.report_flag_receipts (
    report_id uuid NOT NULL REFERENCES public.listings(id),
    reporter_id uuid NOT NULL REFERENCES public.app_users(id),
    request_id uuid NOT NULL,
    reason text NOT NULL CHECK (reason IN ('privacy','spam','inappropriate','other')),
    PRIMARY KEY (report_id, reporter_id, request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS report_flags_open_person
    ON public.report_flags(report_id, reporter_id) WHERE decision_id IS NULL;
CREATE INDEX IF NOT EXISTS report_moderation_activity_recent
    ON public.report_moderation_activity(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS report_moderation_hidden
    ON public.report_moderation(report_id) WHERE hidden;

REVOKE ALL ON public.report_moderation, public.report_flags, public.report_flag_receipts, public.report_moderation_activity FROM PUBLIC;
GRANT SELECT ON public.report_moderation, public.report_flags, public.report_flag_receipts, public.report_moderation_activity TO penguin_app;
GRANT INSERT(report_id, hidden, revision, last_action, reason),
      UPDATE(hidden, revision, last_action, reason) ON public.report_moderation TO penguin_app;
GRANT INSERT(report_id, reporter_id, reason), UPDATE(decision_id) ON public.report_flags TO penguin_app;
GRANT INSERT(report_id, reporter_id, request_id, reason) ON public.report_flag_receipts TO penguin_app;
GRANT INSERT(report_id, actor_id, actor_name, title, type, action, reason, review_version)
    ON public.report_moderation_activity TO penguin_app;
GRANT UPDATE(object_key, content_type, size_bytes) ON public.listing_images TO penguin_app;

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

    -- All moderation decisions also lock the listing first. This separate read
    -- observes a concurrent hide that completed while acquiring that lock.
    IF EXISTS (
        SELECT 1 FROM public.report_moderation m
        WHERE m.report_id = NEW.listing_id AND m.hidden
    ) THEN
        RAISE EXCEPTION 'Listing does not exist.' USING ERRCODE = '23503';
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


COMMIT;
