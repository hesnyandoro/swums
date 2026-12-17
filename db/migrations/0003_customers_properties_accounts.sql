CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  -- Sign-in phone in +254 format. NULL for a resident with no phone, who gets MANUAL notices.
  phone text,
  email text,
  -- id_number is optional and collected only for a documented purpose. The Worker encrypts
  -- it with a key held outside the database; the keyed hash carries the uniqueness rule.
  id_number_ciphertext bytea,
  id_number_hmac bytea,
  -- Decision D8: bills and SMS language. Stays 'en' unless Swahili is approved.
  language text NOT NULL DEFAULT 'en',
  status text NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customers_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT customers_phone_format CHECK (phone ~ '^\+254[17][0-9]{8}$'),
  CONSTRAINT customers_email_format CHECK (email ~ '^[^@\s]+@[^@\s]+$'),
  CONSTRAINT customers_id_number_pair CHECK ((id_number_ciphertext IS NULL) = (id_number_hmac IS NULL)),
  CONSTRAINT customers_id_number_hmac_key UNIQUE (id_number_hmac),
  CONSTRAINT customers_language_check CHECK (language IN ('en', 'sw')),
  CONSTRAINT customers_status_check CHECK (status IN ('ACTIVE', 'INACTIVE'))
);

CREATE INDEX customers_phone_idx ON customers (phone) WHERE phone IS NOT NULL;

CREATE TRIGGER customers_set_updated_at
  BEFORE UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE properties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  address text NOT NULL,
  lr_number text,
  latitude numeric(9, 6),
  longitude numeric(9, 6),
  -- Informational only: billing always goes to the account's customer.
  owner_customer_id uuid REFERENCES customers (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT properties_address_not_blank CHECK (btrim(address) <> ''),
  CONSTRAINT properties_coordinates_pair CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CONSTRAINT properties_latitude_range CHECK (latitude BETWEEN -90 AND 90),
  CONSTRAINT properties_longitude_range CHECK (longitude BETWEEN -180 AND 180)
);

CREATE INDEX properties_owner_customer_id_idx ON properties (owner_customer_id) WHERE owner_customer_id IS NOT NULL;

CREATE TRIGGER properties_set_updated_at
  BEFORE UPDATE ON properties
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Decouples the person from the money. The balance is never stored here: it is the sum
-- of the ledger (B1.08).
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Printed on the bill; the Paybill account reference and the portal linking key.
  account_number text NOT NULL,
  customer_id uuid NOT NULL REFERENCES customers (id),
  property_id uuid NOT NULL REFERENCES properties (id),
  tariff_category tariff_category NOT NULL DEFAULT 'DOMESTIC',
  status text NOT NULL DEFAULT 'ACTIVE',
  opened_on date NOT NULL,
  closed_on date,
  -- T: the date of the opening reading and opening balance; the first billed interval starts here.
  opening_balance_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT accounts_account_number_key UNIQUE (account_number),
  CONSTRAINT accounts_account_number_format CHECK (account_number ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  CONSTRAINT accounts_status_check CHECK (status IN ('ACTIVE', 'CLOSED')),
  CONSTRAINT accounts_closed_on_matches_status CHECK ((status = 'CLOSED') = (closed_on IS NOT NULL)),
  CONSTRAINT accounts_closed_after_opened CHECK (closed_on >= opened_on)
);

CREATE INDEX accounts_customer_id_idx ON accounts (customer_id);
CREATE INDEX accounts_property_id_idx ON accounts (property_id);

CREATE TRIGGER accounts_set_updated_at
  BEFORE UPDATE ON accounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
