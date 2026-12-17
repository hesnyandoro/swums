/// <reference types="@cloudflare/workers-types" />

/**
 * Bindings and non-secret vars. The names are the same in every environment.
 * wrangler.toml points them at different Hyperdrive configs, buckets, and queues.
 * Secrets (Daraja, SMS, hook signing keys, role passwords) are not vars.
 */
export interface Env {
  /** Caching disabled. Balances, payments, invoices, and reads after writes. */
  HYPERDRIVE: Hyperdrive
  /** Cached Hyperdrive config. Dashboards and reports only. */
  HYPERDRIVE_CACHED: Hyperdrive
  OBJECTS: R2Bucket
  /** Static site built from apps/web. API paths that are not files fall through. */
  ASSETS: Fetcher
  MPESA_INBOX: Queue
  /** "local", "test", or "production". */
  ENVIRONMENT: string
  /** "true" or "false". Phase 1 keeps this "false" in every environment. */
  RESIDENT_SIGNIN_ENABLED: string
  /** "true" only outside production. The production value is "false". */
  AS_OF_CLOCK_ENABLED: string
  /** "fake" on local and test. "supabase" on production. */
  CUSTOMER_AUTH_ADAPTER: string
  /** "mock", "daraja-sandbox", or "phase1-stub". */
  PAYMENTS_MODE: string
  /** Standing mode is "mock". Live SMS is an exit test, not the committed config. */
  SMS_MODE: string
  /** Placeholder in git. The deploy workflow may substitute a GitHub variable. */
  CF_ACCESS_TEAM_DOMAIN: string
  /** Placeholder in git. One Access application covers /admin and /read. */
  CF_ACCESS_AUD: string
  /** Always "false" in Phase 1. A declaration the config guard enforces. */
  REAL_RESIDENT_DATA: string
}
