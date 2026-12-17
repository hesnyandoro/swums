-- Late fees are their own records so a posted invoice stays immutable (spec §4).
-- One fee per invoice; a waiver is a CREDIT note with late_fee_id set (B1.17).
CREATE TABLE late_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES invoices (id),
  amount_kes numeric(14, 2) NOT NULL,
  applied_on date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT late_fees_invoice_id_key UNIQUE (invoice_id),
  CONSTRAINT late_fees_amount_positive CHECK (amount_kes > 0),
  CONSTRAINT late_fees_status_check CHECK (status IN ('OPEN', 'WAIVED'))
);

CREATE INDEX late_fees_status_idx ON late_fees (status);

CREATE TRIGGER late_fees_set_updated_at
  BEFORE UPDATE ON late_fees
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Credit and debit notes: the only way to correct a posted invoice at launch (spec §4).
-- A waiver is a CREDIT note with late_fee_id set for the full fee amount.
CREATE TABLE notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_type text NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts (id),
  original_invoice_id uuid REFERENCES invoices (id),
  late_fee_id uuid REFERENCES late_fees (id),
  reason text NOT NULL,
  amount_kes numeric(14, 2) NOT NULL,
  approved_by uuid NOT NULL REFERENCES staff_users (id),
  posted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notes_note_type_check CHECK (note_type IN ('CREDIT', 'DEBIT')),
  CONSTRAINT notes_reason_not_blank CHECK (btrim(reason) <> ''),
  CONSTRAINT notes_amount_positive CHECK (amount_kes > 0),
  -- late_fee_id is only for a late-fee waiver credit note.
  CONSTRAINT notes_late_fee_only_on_credit CHECK (
    late_fee_id IS NULL OR note_type = 'CREDIT'
  )
);

CREATE INDEX notes_account_id_idx ON notes (account_id);
CREATE INDEX notes_original_invoice_id_idx ON notes (original_invoice_id)
  WHERE original_invoice_id IS NOT NULL;
CREATE INDEX notes_late_fee_id_idx ON notes (late_fee_id) WHERE late_fee_id IS NOT NULL;
