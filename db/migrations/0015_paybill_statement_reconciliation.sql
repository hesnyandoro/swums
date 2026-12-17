-- B2.04 / INV-13: Paybill statement import and reconciliation.
-- PAYBILL and STK_PUSH only; CASH, BANK and TILL are never reconciled against
-- a Paybill statement. covered_through is the statement period end (DATE).

CREATE TABLE statement_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  imported_at timestamptz NOT NULL DEFAULT now(),
  imported_by uuid NOT NULL REFERENCES staff_users (id),
  covered_through date NOT NULL,
  row_count integer NOT NULL,
  difference_count integer NOT NULL DEFAULT 0,
  -- SHA-256 hex of the normalised CSV body; re-import of the same file is a no-op.
  content_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT statement_imports_row_count_nonnegative CHECK (row_count >= 0),
  CONSTRAINT statement_imports_difference_count_nonnegative CHECK (difference_count >= 0),
  CONSTRAINT statement_imports_content_hash_not_blank CHECK (btrim(content_hash) <> '')
);

CREATE UNIQUE INDEX statement_imports_content_hash_key
  ON statement_imports (content_hash);

CREATE INDEX statement_imports_covered_through_idx
  ON statement_imports (covered_through DESC, imported_at DESC);

CREATE TABLE statement_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_id uuid NOT NULL REFERENCES statement_imports (id),
  transaction_ref text NOT NULL,
  amount_kes numeric(14, 2) NOT NULL,
  paid_at timestamptz NOT NULL,
  bill_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT statement_rows_amount_positive CHECK (amount_kes > 0),
  CONSTRAINT statement_rows_transaction_ref_not_blank CHECK (btrim(transaction_ref) <> '')
);

-- One TransID per statement import (M-Pesa receipt numbers are unique).
CREATE UNIQUE INDEX statement_rows_statement_ref_key
  ON statement_rows (statement_id, transaction_ref);

CREATE INDEX statement_rows_transaction_ref_idx ON statement_rows (transaction_ref);

ALTER TABLE payments
  ADD COLUMN reconciled_at timestamptz,
  ADD COLUMN statement_id uuid REFERENCES statement_imports (id);

CREATE INDEX payments_statement_id_idx
  ON payments (statement_id)
  WHERE statement_id IS NOT NULL;

CREATE INDEX payments_reconciled_at_idx
  ON payments (reconciled_at)
  WHERE reconciled_at IS NOT NULL;
