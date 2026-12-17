-- Maps each Cloudflare Access identity to a role; an unknown e-mail is denied (spec §9.1).
-- SWUMS stores no passwords. Roles follow spec §2.2 plus the field reader; the permission
-- matrix itself is B1.10.
CREATE TABLE staff_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  display_name text,
  role text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_users_email_key UNIQUE (email),
  -- Access identities compare case-insensitively, so only the lower-case form is stored.
  CONSTRAINT staff_users_email_format CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+$'),
  CONSTRAINT staff_users_role_check CHECK (role IN ('ADMIN', 'BILLING_CLERK', 'SUPPORT', 'MANAGER', 'READER'))
);

CREATE TRIGGER staff_users_set_updated_at
  BEFORE UPDATE ON staff_users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Insert-only for app_rw (spec §9.3): who, what, when, old and new values. Values that
-- hold personal data are masked or reduced to field names by the writer.
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_kind text NOT NULL,
  actor_staff_id uuid REFERENCES staff_users (id),
  -- No foreign key, so the customer data-rights function (B3.03) is never blocked by history.
  actor_customer_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  reason text,
  old_values jsonb,
  new_values jsonb,
  request_id text,
  CONSTRAINT audit_log_actor_kind_check CHECK (actor_kind IN ('STAFF', 'CUSTOMER', 'SYSTEM')),
  CONSTRAINT audit_log_actor_matches_kind CHECK (
    (actor_kind = 'STAFF' AND actor_staff_id IS NOT NULL AND actor_customer_id IS NULL)
    OR (actor_kind = 'CUSTOMER' AND actor_customer_id IS NOT NULL AND actor_staff_id IS NULL)
    OR (actor_kind = 'SYSTEM' AND actor_staff_id IS NULL AND actor_customer_id IS NULL)
  ),
  CONSTRAINT audit_log_action_not_blank CHECK (btrim(action) <> ''),
  CONSTRAINT audit_log_entity_not_blank CHECK (btrim(entity_type) <> '' AND btrim(entity_id) <> ''),
  CONSTRAINT audit_log_values_are_objects CHECK (
    (old_values IS NULL OR jsonb_typeof(old_values) = 'object')
    AND (new_values IS NULL OR jsonb_typeof(new_values) = 'object')
  )
);

CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id, occurred_at);
CREATE INDEX audit_log_occurred_at_idx ON audit_log (occurred_at);
CREATE INDEX audit_log_actor_staff_id_idx ON audit_log (actor_staff_id) WHERE actor_staff_id IS NOT NULL;
