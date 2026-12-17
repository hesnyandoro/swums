-- B2.01 / INV-19: store server-recomputed consumption and review flags on readings.
-- reading_value remains NUMERIC(12,3) (Decision D5: up to 3 decimal dials).
ALTER TABLE meter_readings
  ADD COLUMN consumption_m3 numeric(12, 3),
  ADD COLUMN flags text[] NOT NULL DEFAULT '{}';

ALTER TABLE meter_readings
  ADD CONSTRAINT meter_readings_consumption_non_negative CHECK (
    consumption_m3 IS NULL OR consumption_m3 >= 0
  ),
  ADD CONSTRAINT meter_readings_flags_known CHECK (
    flags <@ ARRAY[
      'CLOCK_SKEW',
      'GPS_DISTANCE',
      'PREVIOUS_MISMATCH',
      'PHOTO_PENDING'
    ]::text[]
  );

CREATE INDEX meter_readings_status_round_date_idx
  ON meter_readings (status, round_date);

CREATE INDEX meter_readings_meter_id_round_date_idx
  ON meter_readings (meter_id, round_date);
