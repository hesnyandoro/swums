-- Billing run state machine (spec §4, §7.3). Cron never posts or sends bills; an admin
-- walks DRAFT → … → POSTED → DISPATCHED. Only one non-cancelled run per billing_period.
CREATE TABLE billing_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Reading month YYYY-MM (for example 2027-01).
  billing_period text NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT',
  initiated_by uuid REFERENCES staff_users (id),
  -- Must differ from initiated_by when more than one admin exists (enforced in B2.06).
  approved_by uuid REFERENCES staff_users (id),
  dump_override_reason text,
  dump_override_by uuid REFERENCES staff_users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  posted_at timestamptz,
  CONSTRAINT billing_runs_period_format CHECK (billing_period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT billing_runs_status_check CHECK (
    status IN (
      'DRAFT',
      'CALCULATING',
      'CALCULATED',
      'APPROVED',
      'POSTED',
      'DISPATCHED',
      'FAILED',
      'CANCELLED'
    )
  ),
  CONSTRAINT billing_runs_posted_at_matches_status CHECK (
    status NOT IN ('POSTED', 'DISPATCHED') OR posted_at IS NOT NULL
  )
);

-- One non-cancelled run per billing_period (spec §4 uniqueness).
CREATE UNIQUE INDEX billing_runs_one_active_per_period
  ON billing_runs (billing_period)
  WHERE status <> 'CANCELLED';

CREATE INDEX billing_runs_status_idx ON billing_runs (status);

CREATE TRIGGER billing_runs_set_updated_at
  BEFORE UPDATE ON billing_runs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE billing_run_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  billing_run_id uuid NOT NULL REFERENCES billing_runs (id),
  account_id uuid NOT NULL REFERENCES accounts (id),
  status text NOT NULL,
  message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_run_items_run_account_key UNIQUE (billing_run_id, account_id),
  CONSTRAINT billing_run_items_status_check CHECK (
    status IN ('OK', 'SKIPPED_NEEDS_READING', 'ERROR')
  )
);

CREATE INDEX billing_run_items_account_id_idx ON billing_run_items (account_id);

CREATE TRIGGER billing_run_items_set_updated_at
  BEFORE UPDATE ON billing_run_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
