-- Supabase only (`pnpm db:migrate --target supabase`). Supabase creates anon and
-- authenticated for its Data API. SWUMS turns the Data API off and talks to Postgres only
-- through the Worker, so these roles get no privileges on SWUMS objects either (spec §5.4).
--
-- Row Level Security deny-all is deliberately not enabled: without policies it would
-- also block app_rw and make pg_dump as backup_ro fail, and Supabase does not let us
-- grant BYPASSRLS. Data API off is the control; B2.05 verifies it on swums-prod.
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA swums_meta FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON SCHEMA swums_meta FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
