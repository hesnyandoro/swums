-- B2.09 / INV-12: late-fee job log (skip reasons, force runs, fees applied).
-- Spec §5.1: every run (cron or manual) writes outcome and blocking gates here.
CREATE TABLE late_fee_job_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_at timestamptz NOT NULL DEFAULT now(),
  as_of_date date NOT NULL,
  outcome text NOT NULL,
  blocking_gates text[] NOT NULL DEFAULT '{}',
  fees_applied integer NOT NULL DEFAULT 0,
  -- Null for the daily cron; set for a manual / force run.
  run_by uuid REFERENCES staff_users (id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT late_fee_job_runs_outcome_check CHECK (
    outcome IN ('APPLIED', 'SKIPPED', 'FORCED')
  ),
  CONSTRAINT late_fee_job_runs_fees_non_negative CHECK (fees_applied >= 0),
  CONSTRAINT late_fee_job_runs_forced_has_reason CHECK (
    outcome <> 'FORCED'
    OR (reason IS NOT NULL AND btrim(reason) <> '')
  ),
  CONSTRAINT late_fee_job_runs_gates_known CHECK (
    blocking_gates <@ ARRAY[
      'QUEUE_BACKLOG',
      'OPEN_DEAD_LETTERS',
      'UNDISMISSED_UNMATCHED',
      'STATEMENT_NOT_COVERED',
      'RECONCILIATION_DIFFERENCE'
    ]::text[]
  )
);

CREATE INDEX late_fee_job_runs_run_at_idx ON late_fee_job_runs (run_at DESC);
CREATE INDEX late_fee_job_runs_as_of_date_idx ON late_fee_job_runs (as_of_date DESC);

-- INV-15 style uniqueness for late-fee notice SMS (one per account + period).
CREATE UNIQUE INDEX notifications_late_fee_notice_unique
  ON notifications (account_id, period, kind, channel)
  WHERE kind = 'LATE_FEE_NOTICE';
