CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- Shared by accounts.tariff_category and tariffs.customer_category (spec §4).
CREATE DOMAIN tariff_category AS text
  CONSTRAINT tariff_category_check CHECK (VALUE IN ('DOMESTIC', 'MULTI_DWELLING', 'COMMERCIAL', 'INSTITUTION'));
