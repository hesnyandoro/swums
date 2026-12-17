-- CustomerIdentity (spec §4, §9.1): links a Supabase Auth subject to a Customer.
-- Partial unique index: one active link per (provider, subject); unlinked rows stay as history.
-- B3.01 owns link/unlink. No Auth user delete (Worker has no service-role key).
CREATE TABLE customer_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL DEFAULT 'supabase',
  -- Supabase Auth user id (JWT sub).
  subject text NOT NULL,
  customer_id uuid NOT NULL REFERENCES customers (id),
  verified_phone text NOT NULL,
  linked_at timestamptz NOT NULL,
  unlinked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_identities_provider_check CHECK (provider = 'supabase'),
  CONSTRAINT customer_identities_subject_not_blank CHECK (btrim(subject) <> ''),
  CONSTRAINT customer_identities_phone_format CHECK (verified_phone ~ '^\+254[17][0-9]{8}$'),
  CONSTRAINT customer_identities_unlinked_after_linked CHECK (
    unlinked_at IS NULL OR unlinked_at >= linked_at
  )
);

-- INV-16: at most one active link per Supabase subject.
CREATE UNIQUE INDEX customer_identities_active_provider_subject_key
  ON customer_identities (provider, subject)
  WHERE unlinked_at IS NULL;

CREATE INDEX customer_identities_customer_id_idx ON customer_identities (customer_id);
CREATE INDEX customer_identities_subject_idx ON customer_identities (subject);
