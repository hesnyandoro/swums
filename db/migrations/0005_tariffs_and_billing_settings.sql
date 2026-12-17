-- Versioned, admin-editable tariffs (spec §4, §7.1). Each invoice keeps the version it
-- was billed under, so a published version is immutable; changes are a new version.
CREATE TABLE tariffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  version integer NOT NULL,
  customer_category tariff_category NOT NULL,
  effective_date date NOT NULL,
  -- Last day the version applies (inclusive); NULL is open-ended.
  expiry_date date,
  -- For example 'GN 2703'.
  source text NOT NULL,
  fixed_charge_kes numeric(14, 2) NOT NULL DEFAULT 0,
  sewerage_percent numeric(5, 2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'DRAFT',
  published_by uuid REFERENCES staff_users (id),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tariffs_category_version_key UNIQUE (customer_category, version),
  CONSTRAINT tariffs_version_positive CHECK (version > 0),
  CONSTRAINT tariffs_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT tariffs_source_not_blank CHECK (btrim(source) <> ''),
  CONSTRAINT tariffs_expiry_after_effective CHECK (expiry_date >= effective_date),
  CONSTRAINT tariffs_fixed_charge_non_negative CHECK (fixed_charge_kes >= 0),
  CONSTRAINT tariffs_sewerage_percent_range CHECK (sewerage_percent BETWEEN 0 AND 100),
  CONSTRAINT tariffs_status_check CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
  CONSTRAINT tariffs_published_at_matches_status CHECK ((status = 'DRAFT') = (published_at IS NULL)),
  CONSTRAINT tariffs_published_ranges_no_overlap
    EXCLUDE USING gist (customer_category WITH =, daterange(effective_date, expiry_date, '[]') WITH &&)
    WHERE (status = 'PUBLISHED')
);

CREATE TRIGGER tariffs_set_updated_at
  BEFORE UPDATE ON tariffs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Slabs hold cumulative upper limits; a slab covers volume above the previous slab's
-- upper limit (0 for slab 1) up to and including its own.
CREATE TABLE tariff_slabs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tariff_id uuid NOT NULL REFERENCES tariffs (id) ON DELETE CASCADE,
  slab_no smallint NOT NULL,
  -- NULL is open-ended; only the last slab, checked when the tariff is published.
  upper_m3 numeric(10, 3),
  rate_per_m3 numeric(10, 2) NOT NULL,
  CONSTRAINT tariff_slabs_tariff_id_slab_no_key UNIQUE (tariff_id, slab_no),
  CONSTRAINT tariff_slabs_slab_no_positive CHECK (slab_no >= 1),
  CONSTRAINT tariff_slabs_upper_positive CHECK (upper_m3 > 0),
  CONSTRAINT tariff_slabs_rate_non_negative CHECK (rate_per_m3 >= 0)
);

CREATE FUNCTION tariffs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  slab_count integer;
  max_slab_no integer;
  open_count integer;
  open_slab_no integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'tariff % is %; only a DRAFT tariff can be deleted', OLD.id, OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'DRAFT' THEN
    IF NEW.status = 'RETIRED' THEN
      RAISE EXCEPTION 'tariff % cannot move from DRAFT to RETIRED', OLD.id USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'PUBLISHED' THEN
      SELECT count(*), max(slab_no), count(*) FILTER (WHERE upper_m3 IS NULL), max(slab_no) FILTER (WHERE upper_m3 IS NULL)
        INTO slab_count, max_slab_no, open_count, open_slab_no
        FROM tariff_slabs WHERE tariff_id = NEW.id;
      IF slab_count = 0 OR max_slab_no <> slab_count THEN
        RAISE EXCEPTION 'tariff % slabs must run 1..n without gaps', NEW.id USING ERRCODE = 'check_violation';
      END IF;
      IF open_count <> 1 OR open_slab_no <> max_slab_no THEN
        RAISE EXCEPTION 'tariff % must have exactly one open-ended slab, and it must be the last', NEW.id
          USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (
        SELECT FROM tariff_slabs lower_slab
        JOIN tariff_slabs upper_slab
          ON upper_slab.tariff_id = lower_slab.tariff_id AND upper_slab.slab_no = lower_slab.slab_no + 1
        WHERE lower_slab.tariff_id = NEW.id AND upper_slab.upper_m3 <= lower_slab.upper_m3
      ) THEN
        RAISE EXCEPTION 'tariff % slab upper limits must strictly increase', NEW.id USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- Published or retired: the rows invoices point at never change. Allowed: retiring a
  -- published version, and closing an open-ended version so its successor can start.
  IF (to_jsonb(NEW) - 'status' - 'expiry_date' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'expiry_date' - 'updated_at')
    OR (NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED'))
    OR (NEW.expiry_date IS DISTINCT FROM OLD.expiry_date AND OLD.expiry_date IS NOT NULL)
  THEN
    RAISE EXCEPTION 'tariff % is %; it is immutable apart from retiring it or setting an expiry date once', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER tariffs_guard
  BEFORE UPDATE OR DELETE ON tariffs
  FOR EACH ROW EXECUTE FUNCTION tariffs_guard();

CREATE FUNCTION tariff_slabs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
  touched uuid;
BEGIN
  FOREACH touched IN ARRAY CASE TG_OP
    WHEN 'INSERT' THEN ARRAY[NEW.tariff_id]
    WHEN 'DELETE' THEN ARRAY[OLD.tariff_id]
    ELSE ARRAY[OLD.tariff_id, NEW.tariff_id]
  END LOOP
    -- FOR SHARE waits for a concurrent publish to commit, then sees its status.
    SELECT status INTO parent_status FROM tariffs WHERE id = touched FOR SHARE;
    -- A missing parent means it is being deleted, which tariffs_guard allows only for a DRAFT.
    IF FOUND AND parent_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'tariff % is %; its slabs are immutable', touched, parent_status
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER tariff_slabs_guard
  BEFORE INSERT OR UPDATE OR DELETE ON tariff_slabs
  FOR EACH ROW EXECUTE FUNCTION tariff_slabs_guard();

-- Versioned and effective-dated; an invoice copies its due and proof dates at posting,
-- so a new version never moves an old bill (spec §7.2). Append-only for app_rw.
CREATE TABLE billing_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_from date NOT NULL,
  late_fee_kes numeric(14, 2) NOT NULL DEFAULT 150,
  deposit_kes numeric(14, 2) NOT NULL DEFAULT 0,
  reconnection_fee_kes numeric(14, 2) NOT NULL DEFAULT 0,
  vat_enabled boolean NOT NULL DEFAULT false,
  vat_rate numeric(5, 2),
  due_day smallint NOT NULL DEFAULT 15,
  proof_days_before_due smallint NOT NULL DEFAULT 3,
  reminder_days smallint[] NOT NULL DEFAULT '{12,15}',
  late_fee_day smallint NOT NULL DEFAULT 16,
  late_fee_block_alert_days smallint NOT NULL DEFAULT 4,
  created_by uuid REFERENCES staff_users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_settings_effective_from_key UNIQUE (effective_from),
  CONSTRAINT billing_settings_late_fee_non_negative CHECK (late_fee_kes >= 0),
  -- No deposit at launch; deposits arrive only with the Move-out decision (spec §7.2, §15).
  CONSTRAINT billing_settings_no_deposit_at_launch CHECK (deposit_kes = 0),
  CONSTRAINT billing_settings_reconnection_fee_non_negative CHECK (reconnection_fee_kes >= 0),
  CONSTRAINT billing_settings_vat_rate_range CHECK (vat_rate BETWEEN 0 AND 100),
  CONSTRAINT billing_settings_vat_rate_when_enabled CHECK (NOT vat_enabled OR vat_rate IS NOT NULL),
  -- Day-of-month settings must exist in every month, February included.
  CONSTRAINT billing_settings_due_day_range CHECK (due_day BETWEEN 1 AND 28),
  CONSTRAINT billing_settings_proof_before_due CHECK (proof_days_before_due >= 0 AND proof_days_before_due < due_day),
  CONSTRAINT billing_settings_reminder_days_range CHECK (
    array_position(reminder_days, NULL) IS NULL AND 1 <= ALL (reminder_days) AND due_day >= ALL (reminder_days)
  ),
  CONSTRAINT billing_settings_late_fee_day_after_due CHECK (late_fee_day > due_day AND late_fee_day <= 28),
  CONSTRAINT billing_settings_block_alert_in_month CHECK (
    late_fee_block_alert_days >= 0 AND late_fee_day + late_fee_block_alert_days <= 28
  )
);
