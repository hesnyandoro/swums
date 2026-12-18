-- The complete table privileges of app_rw, the Worker's role. Re-applied on every run and
-- after a restore (restores use --no-privileges). It starts from nothing, so this file is
-- the whole truth: a new table gets no access until it is listed here.
--
-- app_rw never owns objects and has no CREATE, so it cannot run DDL. No TRUNCATE,
-- REFERENCES or TRIGGER anywhere. backup_ro reads through pg_read_all_data instead.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_rw;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM app_rw;
REVOKE ALL ON ALL TABLES IN SCHEMA swums_meta FROM app_rw;

-- Corrected in place; history that matters goes to audit_log. No DELETE: rows are closed
-- or deactivated, never removed.
GRANT SELECT, INSERT, UPDATE ON
  customers,
  properties,
  accounts,
  meters,
  meter_assignments,
  meter_readings,
  meter_swaps,
  staff_users,
  billing_runs,
  billing_run_items,
  payments,
  payment_intents,
  late_fees,
  notes,
  notifications,
  heartbeat,
  statement_imports,
  late_fee_job_runs,
  -- B3.01: link inserts; unlink sets unlinked_at (never DELETE — history stays).
  customer_identities
TO app_rw;

-- Statement CSV rows are written once per import (B2.04); never rewritten.
GRANT SELECT, INSERT ON statement_rows TO app_rw;

-- Draft tariffs are edited and deleted freely; tariffs_guard and tariff_slabs_guard make
-- published versions immutable. Invoice DRAFT rows are insertable; POSTED immutability is
-- enforced by trigger. app_rw has no DELETE on invoices or lines.
GRANT SELECT, INSERT, UPDATE, DELETE ON tariffs, tariff_slabs TO app_rw;
GRANT SELECT, INSERT, UPDATE ON invoices, invoice_lines TO app_rw;

-- Append-only for app_rw: settings versions, audit trail, ledger, allocations and
-- payment corrections are never rewritten (INV-05). Posted invoices are also protected
-- by trigger even when UPDATE is granted for DRAFT → POSTED and no_late_fee.
GRANT SELECT, INSERT ON
  billing_settings,
  audit_log,
  ledger_entries,
  allocations,
  payment_corrections
TO app_rw;
