-- Payments (spec §4). Invoice_ID is not on Payment: credits allocate to ledger debits.
-- transaction_ref is UNIQUE where not null so a retried M-Pesa callback cannot double-credit.
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL while Unmatched (feeds the admin queue).
  account_id uuid REFERENCES accounts (id),
  amount_kes numeric(14, 2) NOT NULL,
  method text NOT NULL,
  -- M-Pesa TransID / MpesaReceiptNumber.
  transaction_ref text,
  paid_at timestamptz NOT NULL,
  status text NOT NULL,
  -- NULL means automatic (callback / statement import).
  entered_by uuid REFERENCES staff_users (id),
  review_reason text,
  dismissed_at timestamptz,
  dismissed_by uuid REFERENCES staff_users (id),
  dismiss_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_amount_positive CHECK (amount_kes > 0),
  CONSTRAINT payments_method_check CHECK (
    method IN ('PAYBILL', 'TILL', 'STK_PUSH', 'CASH', 'BANK')
  ),
  CONSTRAINT payments_status_check CHECK (status IN ('UNMATCHED', 'CONFIRMED', 'REVERSED')),
  CONSTRAINT payments_dismiss_fields_together CHECK (
    (dismissed_at IS NULL) = (dismissed_by IS NULL)
    AND (dismissed_at IS NULL) = (dismiss_reason IS NULL)
  ),
  CONSTRAINT payments_dismiss_reason_not_blank CHECK (
    dismiss_reason IS NULL OR btrim(dismiss_reason) <> ''
  ),
  CONSTRAINT payments_transaction_ref_not_blank CHECK (
    transaction_ref IS NULL OR btrim(transaction_ref) <> ''
  )
);

-- Idempotency: UNIQUE where not null (spec §4 uniqueness).
CREATE UNIQUE INDEX payments_transaction_ref_key
  ON payments (transaction_ref)
  WHERE transaction_ref IS NOT NULL;

CREATE INDEX payments_status_transaction_ref_idx ON payments (status, transaction_ref);
CREATE INDEX payments_account_id_idx ON payments (account_id) WHERE account_id IS NOT NULL;
CREATE INDEX payments_paid_at_idx ON payments (paid_at);

CREATE TRIGGER payments_set_updated_at
  BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- STK Push intents (spec §4 PaymentIntent).
CREATE TABLE payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id),
  amount_kes numeric(14, 2) NOT NULL,
  phone text NOT NULL,
  checkout_request_id text NOT NULL,
  merchant_request_id text,
  status text NOT NULL DEFAULT 'INITIATED',
  result_code text,
  payment_id uuid REFERENCES payments (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT payment_intents_checkout_request_id_key UNIQUE (checkout_request_id),
  CONSTRAINT payment_intents_amount_positive CHECK (amount_kes > 0),
  CONSTRAINT payment_intents_phone_format CHECK (phone ~ '^\+254[17][0-9]{8}$'),
  CONSTRAINT payment_intents_status_check CHECK (
    status IN ('INITIATED', 'PENDING', 'SUCCESS', 'FAILED', 'CANCELLED', 'EXPIRED')
  ),
  CONSTRAINT payment_intents_checkout_not_blank CHECK (btrim(checkout_request_id) <> '')
);

CREATE INDEX payment_intents_account_id_idx ON payment_intents (account_id);
CREATE INDEX payment_intents_payment_id_idx ON payment_intents (payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX payment_intents_status_idx ON payment_intents (status);

CREATE TRIGGER payment_intents_set_updated_at
  BEFORE UPDATE ON payment_intents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Payment corrections are append-only (spec §4). The original PAYMENT ledger entry is
-- untouched; a correction posts PAYMENT_REVERSAL / new PAYMENT with reference_type
-- PAYMENT_CORRECTION and reference_id = this id.
CREATE TABLE payment_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments (id),
  kind text NOT NULL,
  from_account_id uuid NOT NULL REFERENCES accounts (id),
  -- REASSIGN only.
  to_account_id uuid REFERENCES accounts (id),
  reason text NOT NULL,
  approved_by uuid NOT NULL REFERENCES staff_users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_corrections_kind_check CHECK (kind IN ('REVERSE', 'REASSIGN')),
  CONSTRAINT payment_corrections_reason_not_blank CHECK (btrim(reason) <> ''),
  CONSTRAINT payment_corrections_reassign_has_to CHECK (
    (kind = 'REASSIGN') = (to_account_id IS NOT NULL)
  ),
  CONSTRAINT payment_corrections_reassign_different_account CHECK (
    to_account_id IS NULL OR to_account_id <> from_account_id
  )
);

CREATE INDEX payment_corrections_payment_id_idx ON payment_corrections (payment_id);
CREATE INDEX payment_corrections_from_account_id_idx ON payment_corrections (from_account_id);
