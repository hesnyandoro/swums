-- B2.08: allow filling pdf_r2_key / pdf_sha256 on a POSTED invoice once the
-- PDF consumer stores the object in R2. Posted invoice money fields and lines
-- stay immutable; no_late_fee remains the only other allowed POSTED change.
CREATE OR REPLACE FUNCTION invoices_posted_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'POSTED' THEN
      RAISE EXCEPTION 'posted invoice % is immutable', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'POSTED' THEN
    IF (
      to_jsonb(NEW) - 'no_late_fee' - 'updated_at' - 'pdf_r2_key' - 'pdf_sha256'
    ) IS DISTINCT FROM (
      to_jsonb(OLD) - 'no_late_fee' - 'updated_at' - 'pdf_r2_key' - 'pdf_sha256'
    ) THEN
      RAISE EXCEPTION 'posted invoice % is immutable apart from no_late_fee and pdf fields', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- PDF keys are fill-once: once set they cannot be rewritten.
    IF OLD.pdf_r2_key IS NOT NULL
       AND (
         NEW.pdf_r2_key IS DISTINCT FROM OLD.pdf_r2_key
         OR NEW.pdf_sha256 IS DISTINCT FROM OLD.pdf_sha256
       ) THEN
      RAISE EXCEPTION 'posted invoice % pdf fields are already set', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
