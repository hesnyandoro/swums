CREATE TABLE meters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  serial_number text NOT NULL,
  make text,
  model text,
  installation_date date,
  property_id uuid REFERENCES properties (id),
  dial_digits smallint NOT NULL,
  -- As at the account's opening_balance_date (T), for an account's first meter. A
  -- replacement meter's starting reading and date live on meter_swaps.
  initial_reading_m3 numeric(12, 3) NOT NULL,
  status text NOT NULL DEFAULT 'INSTALLED',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meters_serial_number_key UNIQUE (serial_number),
  CONSTRAINT meters_serial_number_not_blank CHECK (btrim(serial_number) <> ''),
  -- NUMERIC(12,3) holds nine whole digits, and rollover is (10^dial_digits - previous) + current.
  CONSTRAINT meters_dial_digits_range CHECK (dial_digits BETWEEN 1 AND 9),
  CONSTRAINT meters_initial_reading_fits_dials CHECK (
    initial_reading_m3 >= 0 AND initial_reading_m3 < power(10::numeric, dial_digits)
  ),
  CONSTRAINT meters_status_check CHECK (status IN ('INSTALLED', 'FAULTY', 'REMOVED')),
  CONSTRAINT meters_installed_has_property CHECK (status <> 'INSTALLED' OR property_id IS NOT NULL)
);

CREATE INDEX meters_property_id_idx ON meters (property_id) WHERE property_id IS NOT NULL;

CREATE TRIGGER meters_set_updated_at
  BEFORE UPDATE ON meters
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- History is kept by closing the row (to_date). The reader's route is every INSTALLED
-- meter with an open assignment on an ACTIVE account.
CREATE TABLE meter_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id),
  meter_id uuid NOT NULL REFERENCES meters (id),
  from_date date NOT NULL,
  -- Exclusive end: a swap closes the old row on the swap date and opens the new one on it.
  to_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meter_assignments_dates CHECK (to_date IS NULL OR to_date > from_date),
  CONSTRAINT meter_assignments_meter_no_overlap
    EXCLUDE USING gist (meter_id WITH =, daterange(from_date, to_date, '[)') WITH &&),
  CONSTRAINT meter_assignments_account_no_overlap
    EXCLUDE USING gist (account_id WITH =, daterange(from_date, to_date, '[)') WITH &&)
);

CREATE UNIQUE INDEX meter_assignments_one_open_per_account ON meter_assignments (account_id) WHERE to_date IS NULL;
CREATE UNIQUE INDEX meter_assignments_one_open_per_meter ON meter_assignments (meter_id) WHERE to_date IS NULL;

CREATE TRIGGER meter_assignments_set_updated_at
  BEFORE UPDATE ON meter_assignments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE meter_readings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meter_id uuid NOT NULL REFERENCES meters (id),
  -- NULL only when the meter could not be read (NO_ACCESS, METER_FAULTY).
  reading_value numeric(12, 3),
  reading_date date NOT NULL,
  round_date date NOT NULL,
  photo_r2_key text,
  gps_latitude numeric(9, 6),
  gps_longitude numeric(9, 6),
  status text NOT NULL DEFAULT 'PENDING',
  source text NOT NULL,
  -- The reader's Idempotency-Key; uploads upsert on it (spec §8.1).
  client_reading_id uuid,
  captured_at_device timestamptz,
  received_at_server timestamptz NOT NULL DEFAULT now(),
  exception_code text NOT NULL DEFAULT 'NONE',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meter_readings_client_reading_id_key UNIQUE (client_reading_id),
  CONSTRAINT meter_readings_value_non_negative CHECK (reading_value >= 0),
  CONSTRAINT meter_readings_value_present CHECK (
    reading_value IS NOT NULL OR exception_code IN ('NO_ACCESS', 'METER_FAULTY')
  ),
  CONSTRAINT meter_readings_round_date_is_25th CHECK (extract(day FROM round_date) = 25),
  -- A reading taken from the 22nd to the 28th belongs to that month's round; outside the
  -- window an admin assigns the round.
  CONSTRAINT meter_readings_round_date_window CHECK (
    extract(day FROM reading_date) NOT BETWEEN 22 AND 28
    OR round_date = make_date(extract(year FROM reading_date)::int, extract(month FROM reading_date)::int, 25)
  ),
  CONSTRAINT meter_readings_status_check CHECK (
    status IN ('PENDING', 'APPROVED', 'REJECTED', 'REREAD_REQUESTED', 'SUPERSEDED')
  ),
  CONSTRAINT meter_readings_source_check CHECK (source IN ('FIELD_APP', 'ADMIN_ENTRY', 'IMPORT', 'ESTIMATED', 'IOT')),
  CONSTRAINT meter_readings_field_app_has_client_id CHECK (source <> 'FIELD_APP' OR client_reading_id IS NOT NULL),
  CONSTRAINT meter_readings_exception_code_check CHECK (
    exception_code IN ('NONE', 'ROLLOVER_SUSPECTED', 'NEGATIVE', 'HIGH_CONSUMPTION', 'NO_ACCESS', 'METER_FAULTY', 'DUPLICATE')
  ),
  CONSTRAINT meter_readings_gps_pair CHECK ((gps_latitude IS NULL) = (gps_longitude IS NULL)),
  CONSTRAINT meter_readings_gps_latitude_range CHECK (gps_latitude BETWEEN -90 AND 90),
  CONSTRAINT meter_readings_gps_longitude_range CHECK (gps_longitude BETWEEN -180 AND 180)
);

CREATE INDEX meter_readings_meter_id_reading_date_idx ON meter_readings (meter_id, reading_date);
CREATE INDEX meter_readings_round_date_idx ON meter_readings (round_date);

CREATE TRIGGER meter_readings_set_updated_at
  BEFORE UPDATE ON meter_readings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Consumption across a swap = (old final - previous on old meter) + (current - new initial).
CREATE TABLE meter_swaps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id),
  old_meter_id uuid NOT NULL REFERENCES meters (id),
  new_meter_id uuid NOT NULL REFERENCES meters (id),
  old_final_reading_m3 numeric(12, 3) NOT NULL,
  -- As at swap_date, not as at T.
  new_initial_reading_m3 numeric(12, 3) NOT NULL,
  swap_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meter_swaps_distinct_meters CHECK (old_meter_id <> new_meter_id),
  CONSTRAINT meter_swaps_old_final_non_negative CHECK (old_final_reading_m3 >= 0),
  CONSTRAINT meter_swaps_new_initial_non_negative CHECK (new_initial_reading_m3 >= 0)
);

CREATE INDEX meter_swaps_account_id_swap_date_idx ON meter_swaps (account_id, swap_date);
CREATE INDEX meter_swaps_old_meter_id_idx ON meter_swaps (old_meter_id);
CREATE INDEX meter_swaps_new_meter_id_idx ON meter_swaps (new_meter_id);

CREATE TRIGGER meter_swaps_set_updated_at
  BEFORE UPDATE ON meter_swaps
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
