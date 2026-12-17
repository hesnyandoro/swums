-- B2.02: SMS outbox dispatch columns on notifications (spec §4, §5.1, INV-15).
-- Attempt/backoff, destination, body, cost, and last_error so the send consumer
-- can claim PENDING → SENDING → SENT/FAILED without losing rows.

ALTER TABLE notifications
  ADD COLUMN to_phone text,
  ADD COLUMN body text,
  ADD COLUMN attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN max_attempts integer NOT NULL DEFAULT 10,
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN sending_at timestamptz,
  ADD COLUMN last_error text,
  ADD COLUMN cost text;

ALTER TABLE notifications
  ADD CONSTRAINT notifications_to_phone_format CHECK (
    to_phone IS NULL OR to_phone ~ '^\+254[17][0-9]{8}$'
  );

ALTER TABLE notifications
  ADD CONSTRAINT notifications_attempt_count_nonnegative CHECK (attempt_count >= 0);

ALTER TABLE notifications
  ADD CONSTRAINT notifications_max_attempts_positive CHECK (max_attempts > 0);

-- Dispatcher claim set: PENDING/SENDING SMS rows ordered by next_attempt_at.
CREATE INDEX notifications_dispatch_idx
  ON notifications (status, coalesce(next_attempt_at, created_at), created_at)
  WHERE channel = 'SMS' AND status IN ('PENDING', 'SENDING');

-- Receipt sweeper: PENDING RECEIPT rows (re-enqueue after 15 minutes; skip > 48h).
CREATE INDEX notifications_receipt_sweeper_idx
  ON notifications (created_at)
  WHERE kind = 'RECEIPT' AND channel = 'SMS' AND status = 'PENDING';
