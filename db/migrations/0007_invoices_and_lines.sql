-- Invoices and lines (spec §4). A POSTED invoice and its lines are immutable by trigger;
-- corrections are credit or debit notes (see notes). Payment status is derived from
-- allocations to the invoice's INVOICE ledger entry, never stored here.
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number text NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts (id),
  billing_run_id uuid NOT NULL REFERENCES billing_runs (id),
  -- YYYY-MM: reading month ending on the current reading's round_date.
  billing_period text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  tariff_id uuid NOT NULL REFERENCES tariffs (id),
  prev_reading_id uuid REFERENCES meter_readings (id),
  curr_reading_id uuid REFERENCES meter_readings (id),
  -- Set when the period includes a meter replacement.
  meter_swap_id uuid REFERENCES meter_swaps (id),
  usage_m3 numeric(10, 3),
  -- Whole shillings after half-up rounding (spec §4 money rules).
  total_amount_kes numeric(14, 0) NOT NULL,
  due_date date NOT NULL,
  -- due_date minus proof_days_before_due, frozen at posting.
  proof_cutoff_date date NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT',
  -- Admin opt-out before a late fee exists; audited by the writer (spec §4).
  no_late_fee boolean NOT NULL DEFAULT false,
  pdf_r2_key text,
  pdf_sha256 text,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoices_invoice_number_key UNIQUE (invoice_number),
  CONSTRAINT invoices_invoice_number_not_blank CHECK (btrim(invoice_number) <> ''),
  CONSTRAINT invoices_period_format CHECK (billing_period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT invoices_period_order CHECK (period_end >= period_start),
  CONSTRAINT invoices_usage_non_negative CHECK (usage_m3 IS NULL OR usage_m3 >= 0),
  CONSTRAINT invoices_total_non_negative CHECK (total_amount_kes >= 0),
  CONSTRAINT invoices_proof_before_due CHECK (proof_cutoff_date <= due_date),
  CONSTRAINT invoices_status_check CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  CONSTRAINT invoices_posted_at_matches_status CHECK (
    (status = 'POSTED') = (posted_at IS NOT NULL)
  ),
  CONSTRAINT invoices_pdf_pair CHECK ((pdf_r2_key IS NULL) = (pdf_sha256 IS NULL))
);

-- One POSTED invoice per account and billing period (spec §4 uniqueness).
CREATE UNIQUE INDEX invoices_one_posted_per_account_period
  ON invoices (account_id, billing_period)
  WHERE status = 'POSTED';

CREATE INDEX invoices_account_period_due_idx ON invoices (account_id, billing_period, due_date);
CREATE INDEX invoices_billing_run_id_idx ON invoices (billing_run_id);
CREATE INDEX invoices_status_idx ON invoices (status);

CREATE TRIGGER invoices_set_updated_at
  BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- B1.08 precision decision: NUMERIC(14,3) so §11 water and ROUNDING lines
-- (720.135 / -0.135) store exactly. Invoice totals remain whole shillings on invoices.
CREATE TABLE invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES invoices (id),
  line_type text NOT NULL,
  description text,
  quantity numeric(12, 3),
  unit_rate numeric(10, 2),
  amount_kes numeric(14, 3) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_lines_line_type_check CHECK (
    line_type IN ('WATER', 'FIXED_CHARGE', 'SEWERAGE', 'VAT', 'ADJUSTMENT', 'ROUNDING')
  )
);

CREATE INDEX invoice_lines_invoice_id_idx ON invoice_lines (invoice_id);

-- Posted invoices and their lines cannot be updated or deleted (spec §4 immutability).
-- DRAFT and CANCELLED rows may still change until posting. no_late_fee on a POSTED
-- invoice is the only allowed field change (admin opt-out before a fee exists).
CREATE FUNCTION invoices_posted_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'POSTED' THEN
      RAISE EXCEPTION 'posted invoice % is immutable', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'POSTED' THEN
    IF (to_jsonb(NEW) - 'no_late_fee' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'no_late_fee' - 'updated_at') THEN
      RAISE EXCEPTION 'posted invoice % is immutable apart from no_late_fee', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER invoices_posted_immutable
  BEFORE UPDATE OR DELETE ON invoices
  FOR EACH ROW EXECUTE FUNCTION invoices_posted_immutable();

CREATE FUNCTION invoice_lines_posted_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
  touched uuid;
BEGIN
  FOREACH touched IN ARRAY CASE TG_OP
    WHEN 'INSERT' THEN ARRAY[NEW.invoice_id]
    WHEN 'DELETE' THEN ARRAY[OLD.invoice_id]
    ELSE ARRAY[OLD.invoice_id, NEW.invoice_id]
  END LOOP
    SELECT status INTO parent_status FROM invoices WHERE id = touched FOR SHARE;
    IF FOUND AND parent_status = 'POSTED' THEN
      RAISE EXCEPTION 'invoice % is POSTED; its lines are immutable', touched
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER invoice_lines_posted_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION invoice_lines_posted_immutable();
