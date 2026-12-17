-- Least-privilege roles (spec §5.4, §9.3). Runs on the admin connection: the container
-- superuser locally and in CI, the `postgres` role on Supabase. Idempotent: re-run after
-- every restore, because dumps carry no roles or passwords (spec §10 R3).
--
-- No passwords are set here. A LOGIN role without a password cannot sign in over
-- password authentication until an operator runs ALTER ROLE ... PASSWORD from a secret
-- store. Local and CI Postgres use trust auth on an ephemeral container.
--
--   migrator   owns every SWUMS table; DDL from CI only
--   app_rw     the Worker; DML only, no DDL; INSERT/SELECT only on append-only tables
--   backup_ro  nightly pg_dump; read-only through pg_read_all_data
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['migrator', 'app_rw', 'backup_ro'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = role_name) THEN
      BEGIN
        EXECUTE format('CREATE ROLE %I LOGIN', role_name);
      -- Parallel CI/test workers can race: Postgres may raise duplicate_object
      -- (42710) or unique_violation (23505) on pg_authid.rolname.
      EXCEPTION WHEN duplicate_object OR unique_violation THEN
        NULL;
      END;
    END IF;

    -- Changing these attributes needs a true superuser, which Supabase does not give us,
    -- so a role that has drifted is reported instead of silently "fixed".
    IF EXISTS (
      SELECT FROM pg_roles
      WHERE rolname = role_name
        AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR NOT rolcanlogin)
    ) THEN
      RAISE EXCEPTION 'role % must be LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS', role_name;
    END IF;
  END LOOP;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO migrator, app_rw', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO backup_ro', current_database());
END
$$;

-- Only migrator creates objects in public; the Worker can use but never change them.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO migrator;
GRANT USAGE ON SCHEMA public TO app_rw, backup_ro;
REVOKE CREATE ON SCHEMA public FROM app_rw, backup_ro;

-- Migration history lives outside public so app_rw cannot see or touch it.
CREATE SCHEMA IF NOT EXISTS swums_meta AUTHORIZATION migrator;
REVOKE ALL ON SCHEMA swums_meta FROM PUBLIC;
GRANT USAGE ON SCHEMA swums_meta TO backup_ro;

GRANT pg_read_all_data TO backup_ro;
