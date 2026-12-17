-- Notifications / SMS outbox (spec §4). delivered_at is set once by the delivery-report
-- HTTP handler and never overwritten (INV-14 lands in B2.03).
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES accounts (id),
  -- Billing period YYYY-MM for bill/reminder kinds; NULL for receipts and OTPs.
  period text,
  kind text NOT NULL,
  channel text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  provider_message_id text,
  provider_status_code text,
  dlr_status text,
  dlr_failure_reason text,
  -- Set once on the first final Success delivery report; never overwritten.
  delivered_at timestamptz,
  payment_id uuid REFERENCES payments (id),
  -- MANUAL notices only.
  recorded_by uuid REFERENCES staff_users (id),
  recorded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_kind_check CHECK (
    kind IN (
      'BILL',
      'REMINDER_12',
      'REMINDER_15',
      'RECEIPT',
      'LATE_FEE_NOTICE',
      'SIGNIN_OTP',
      'SIGNED_LINK'
    )
  ),
  CONSTRAINT notifications_channel_check CHECK (
    channel IN ('SMS', 'EMAIL', 'MANUAL')
  ),
  CONSTRAINT notifications_status_check CHECK (
    status IN ('PENDING', 'SENDING', 'SENT', 'FAILED')
  ),
  CONSTRAINT notifications_period_format CHECK (
    period IS NULL OR period ~ '^\d{4}-(0[1-9]|1[0-2])$'
  ),
  CONSTRAINT notifications_manual_fields CHECK (
    (channel = 'MANUAL') = (recorded_by IS NOT NULL)
    AND (channel = 'MANUAL') = (recorded_at IS NOT NULL)
  ),
  CONSTRAINT notifications_receipt_has_payment CHECK (
    kind <> 'RECEIPT' OR payment_id IS NOT NULL
  )
);

-- Partial unique: one bill/reminder per account, period, kind and channel (spec §4).
CREATE UNIQUE INDEX notifications_bill_reminder_unique
  ON notifications (account_id, period, kind, channel)
  WHERE kind IN ('BILL', 'REMINDER_12', 'REMINDER_15');

-- Receipts unique per payment (spec §4).
CREATE UNIQUE INDEX notifications_receipt_payment_unique
  ON notifications (payment_id)
  WHERE kind = 'RECEIPT' AND payment_id IS NOT NULL;

CREATE INDEX notifications_account_id_idx ON notifications (account_id) WHERE account_id IS NOT NULL;
CREATE INDEX notifications_status_idx ON notifications (status);
CREATE INDEX notifications_provider_message_id_idx ON notifications (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE TRIGGER notifications_set_updated_at
  BEFORE UPDATE ON notifications
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- delivered_at is set once and never overwritten (spec §4, INV-14 foundation).
CREATE FUNCTION notifications_delivered_at_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.delivered_at IS NOT NULL AND NEW.delivered_at IS DISTINCT FROM OLD.delivered_at THEN
    RAISE EXCEPTION 'notification % delivered_at is immutable once set', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER notifications_delivered_at_guard
  BEFORE UPDATE ON notifications
  FOR EACH ROW EXECUTE FUNCTION notifications_delivered_at_guard();

-- Singleton heartbeat row (spec §10 K2). The 12-hourly Cron writes beat_at = now()
-- WHERE id = 1 through uncached Hyperdrive.
CREATE TABLE heartbeat (
  id smallint PRIMARY KEY,
  beat_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT heartbeat_singleton CHECK (id = 1)
);

INSERT INTO heartbeat (id, beat_at) VALUES (1, now());
