-- B1.16: track STK Query attempts so the scheduled job respects the
-- 60s / 2 / 5 / 10 minute windows without re-querying on every cron tick.
ALTER TABLE payment_intents
  ADD COLUMN query_attempts integer NOT NULL DEFAULT 0;

ALTER TABLE payment_intents
  ADD CONSTRAINT payment_intents_query_attempts_nonnegative CHECK (query_attempts >= 0);
