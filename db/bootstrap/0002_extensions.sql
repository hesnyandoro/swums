-- Core Postgres plus listed extensions only, so the same migrations run on local
-- Docker, Neon and Supabase (spec §5.6). gen_random_uuid() is core since Postgres 13.
-- btree_gist backs the exclusion constraints on meter assignments and tariff versions.
CREATE EXTENSION IF NOT EXISTS btree_gist;
