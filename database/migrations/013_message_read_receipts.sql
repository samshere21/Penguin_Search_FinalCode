-- Each approved handoff has two participants. Only the other participant
-- reads an incoming message. The API scopes writes to that recipient.
BEGIN;

ALTER TABLE public.claim_messages
    ADD COLUMN IF NOT EXISTS recipient_read_at timestamptz;

CREATE INDEX IF NOT EXISTS claim_messages_unread_idx
    ON public.claim_messages (claim_id, sender_id)
    WHERE recipient_read_at IS NULL;

GRANT UPDATE (recipient_read_at) ON public.claim_messages TO penguin_app;

COMMIT;
