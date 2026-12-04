-- Setup copy: run once in numbered order.
BEGIN;
DO $$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'penguin_search_setup_check' THEN
        RAISE EXCEPTION 'Use postgres in penguin_search_setup_check.';
    END IF;
END;
$$;

-- Add the listing fields
ALTER TABLE public.listings
    ADD COLUMN category VARCHAR(40)
        NOT NULL DEFAULT 'Other',

    ADD COLUMN location_label VARCHAR(120),

    ADD COLUMN item_date DATE,

    ADD COLUMN updated_at TIMESTAMPTZ
        NOT NULL DEFAULT now(),

    ADD CONSTRAINT listings_category_check
        CHECK (
            category IN (
                'Electronics',
                'Bags',
                'Keys',
                'Clothing',
                'Books',
                'Documents',
                'Other'
            )
        ),

    ADD CONSTRAINT listings_location_check
        CHECK (
            location_label IS NULL
            OR length(trim(location_label)) > 0
        );


-- Create the timestamp fucntion and trigger
CREATE FUNCTION public.touch_listing_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER listings_touch_updated_at
BEFORE UPDATE ON public.listings
FOR EACH ROW
EXECUTE FUNCTION public.touch_listing_updated_at();

-- Create the listings_images table
CREATE TABLE public.listing_images (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    listing_id UUID NOT NULL
        REFERENCES public.listings(id),

    object_key TEXT NOT NULL UNIQUE
        CHECK (length(trim(object_key)) > 0),

    content_type TEXT NOT NULL
        CHECK (
            content_type IN ('image/jpeg', 'image/png')
        ),

    size_bytes INTEGER NOT NULL
        CHECK (
            size_bytes BETWEEN 1 AND 5000000
        ),

    sort_order SMALLINT NOT NULL
        CHECK (sort_order BETWEEN 1 AND 3),

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT listing_images_slot_unique
        UNIQUE (listing_id, sort_order)
);


-- Grant the backend permissions
-- Allow the backend to supply the new listing details.
GRANT INSERT (category, location_label, item_date)
ON public.listings TO penguin_app;

-- Allow those details to be edited.
GRANT UPDATE (category, location_label, item_date)
ON public.listings TO penguin_app;

-- Keep photo records unavailable through PUBLIC grants.
REVOKE ALL ON public.listing_images FROM PUBLIC;

-- Allow the backend to read photo information.
GRANT SELECT
ON public.listing_images TO penguin_app;

-- Allow the backend to add photo information.
GRANT INSERT (
    listing_id,
    object_key,
    content_type,
    size_bytes,
    sort_order
)
ON public.listing_images TO penguin_app;
COMMIT;
