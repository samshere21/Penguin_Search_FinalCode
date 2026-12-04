BEGIN;
CREATE TABLE public.claim_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  claim_id uuid NOT NULL REFERENCES public.claims(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES public.app_users(id),
  send_key text NOT NULL,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (claim_id, sender_id, send_key)
);
CREATE INDEX claim_messages_thread_idx ON public.claim_messages (claim_id, id DESC);
REVOKE ALL ON public.claim_messages FROM PUBLIC;
GRANT SELECT, INSERT (claim_id, sender_id, send_key, body)
  ON public.claim_messages TO penguin_app;
COMMIT;
