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
  staff_users
TO app_rw;

-- Draft tariffs are edited and deleted freely; tariffs_guard and tariff_slabs_guard make
-- published versions immutable.
GRANT SELECT, INSERT, UPDATE, DELETE ON tariffs, tariff_slabs TO app_rw;

-- Append-only for app_rw: settings versions and the audit trail are never rewritten.
-- Ledger, allocation and invoice tables join this list in B1.08.
GRANT SELECT, INSERT ON billing_settings, audit_log TO app_rw;
