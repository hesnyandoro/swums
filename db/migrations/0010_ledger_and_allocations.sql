-- Append-only ledger: source of truth for balances (spec §4). app_rw has INSERT and
-- SELECT only. ADJUSTMENT, DEPOSIT_OFFSET and REFUND are not in the launch set (INV-06).
CREATE TABLE ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id),
  entry_type text NOT NULL,
  -- Positive means the customer owes more; negative is a credit to the customer.
  amount_kes numeric(14, 2) NOT NULL,
  reference_type text NOT NULL,
  reference_id uuid NOT NULL,
  posted_at timestamptz NOT NULL,
  created_by uuid REFERENCES staff_users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_entries_reference_key UNIQUE (entry_type, reference_type, reference_id),
  -- Launch entry types only (INV-06). A database check rejects blocked types.
  CONSTRAINT ledger_entries_entry_type_check CHECK (
    entry_type IN (
      'OPENING_BALANCE',
      'INVOICE',
      'LATE_FEE',
      'PAYMENT',
      'PAYMENT_REVERSAL',
      'CREDIT_NOTE',
      'DEBIT_NOTE'
    )
  ),
  CONSTRAINT ledger_entries_blocked_types_at_launch CHECK (
    entry_type NOT IN ('ADJUSTMENT', 'DEPOSIT_OFFSET', 'REFUND')
  ),
  CONSTRAINT ledger_entries_amount_nonzero CHECK (amount_kes <> 0),
  CONSTRAINT ledger_entries_reference_type_not_blank CHECK (btrim(reference_type) <> '')
);

CREATE INDEX ledger_entries_account_posted_at_idx ON ledger_entries (account_id, posted_at);
CREATE INDEX ledger_entries_reference_idx ON ledger_entries (reference_type, reference_id);

-- Append-only allocations (spec §4). A negative row cancels an earlier allocation via
-- reverses_allocation_id (UNIQUE). Net allocated per debit never exceeds the debit (INV-05).
CREATE TABLE allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- PAYMENT or CREDIT_NOTE credit, or a negative OPENING_BALANCE.
  credit_entry_id uuid NOT NULL REFERENCES ledger_entries (id),
  -- INVOICE, DEBIT_NOTE, OPENING_BALANCE or LATE_FEE debit.
  debit_entry_id uuid NOT NULL REFERENCES ledger_entries (id),
  -- Negative cancels an earlier allocation (see reverses_allocation_id).
  amount_kes numeric(14, 2) NOT NULL,
  reverses_allocation_id uuid UNIQUE REFERENCES allocations (id),
  -- Payment paid_at, or credit note posted_at.
  credited_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT allocations_amount_nonzero CHECK (amount_kes <> 0),
  CONSTRAINT allocations_credit_debit_distinct CHECK (credit_entry_id <> debit_entry_id),
  -- A reversing row must be negative and point at the row it cancels.
  CONSTRAINT allocations_reversal_shape CHECK (
    (reverses_allocation_id IS NULL AND amount_kes > 0)
    OR (reverses_allocation_id IS NOT NULL AND amount_kes < 0)
  )
);

CREATE INDEX allocations_credit_entry_id_idx ON allocations (credit_entry_id);
CREATE INDEX allocations_debit_entry_id_idx ON allocations (debit_entry_id);
CREATE INDEX allocations_credited_at_idx ON allocations (credited_at);

-- Reject UPDATE/DELETE even for roles that hold table privileges (defense in depth for
-- INV-05). app_rw already has INSERT/SELECT only via grants.
CREATE FUNCTION append_only_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; % is not allowed', TG_TABLE_NAME, lower(TG_OP)
    USING ERRCODE = 'check_violation';
END
$$;

CREATE TRIGGER ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();

CREATE TRIGGER allocations_append_only
  BEFORE UPDATE OR DELETE ON allocations
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();

CREATE TRIGGER payment_corrections_append_only
  BEFORE UPDATE OR DELETE ON payment_corrections
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();
