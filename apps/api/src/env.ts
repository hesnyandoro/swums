/// <reference types="@cloudflare/workers-types" />

import type { MpesaInboxMessage } from './modules/payments/inbox'
import type { SmsOutboxMessage } from './modules/notifications/queue'
import type { PdfOutboxMessage } from './modules/billing/pdf-queue'

/**
 * Bindings and non-secret vars. The names are the same in every environment.
 * wrangler.toml points them at different Hyperdrive configs, buckets, and queues.
 * Daraja path tokens, SMS keys, hook signing keys, and role passwords are Worker
 * secrets, not committed vars.
 */
export interface Env {
  /**
   * Caching disabled. Balances, payments, invoices, and reads after writes.
   * Callback handlers (INV-02) must never read this binding on the request path.
   */
  HYPERDRIVE: Hyperdrive
  /** Cached Hyperdrive config. Dashboards and reports only. */
  HYPERDRIVE_CACHED: Hyperdrive
  OBJECTS: R2Bucket
  /** Static site built from apps/web. API paths that are not files fall through. */
  ASSETS: Fetcher
  MPESA_INBOX: Queue<MpesaInboxMessage>
  /** B2.02 SMS send consumer wake-ups (Notification row is the source of truth). */
  SMS_OUTBOX: Queue<SmsOutboxMessage>
  /** B2.08 invoice PDF consumer wake-ups (invoice pdf_* columns are the source of truth). */
  PDF_OUTBOX: Queue<PdfOutboxMessage>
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
  /** Unguessable path token for POST /cb/daraja/c2b/{token}. Worker secret. */
  DARAJA_C2B_CALLBACK_TOKEN: string
  /** Unguessable path token for POST /cb/daraja/stk/{token}. Worker secret. */
  DARAJA_STK_CALLBACK_TOKEN: string
  /**
   * Optional so local unit tests can omit Supabase. Never commit a real value.
   * Prefer JWKS; this is the legacy HS256 secret when the project still uses it.
   */
  SUPABASE_URL?: string
  SUPABASE_JWT_SECRET?: string
  /**
   * Daraja STK secrets (B1.16). Required only when PAYMENTS_MODE=daraja-sandbox.
   * Set via `wrangler secret put` — never commit real values.
   */
  DARAJA_CONSUMER_KEY?: string
  DARAJA_CONSUMER_SECRET?: string
  DARAJA_PASSKEY?: string
  DARAJA_SHORTCODE?: string
  /** Sandbox/production Daraja host. Defaults to sandbox when unset. */
  DARAJA_BASE_URL?: string
  /** Absolute STK callback URL registered with Daraja (includes path token). */
  DARAJA_STK_CALLBACK_URL?: string
  /**
   * Africa's Talking secrets (B2.02). Required only when SMS_MODE=africastalking.
   * Set via `wrangler secret put` — never commit real values.
   */
  AT_API_KEY?: string
  AT_USERNAME?: string
  /** Optional sender / shortcode; omit to use the AT default sender. */
  AT_SENDER?: string
  AT_BASE_URL?: string
  /** Unguessable path token for POST /cb/dlr/{token}. Worker secret (B2.03 / INV-14). */
  AT_DLR_CALLBACK_TOKEN?: string
  /** Test-only as-of override (refused in production by createClock + check:clock). */
  ALLOW_AS_OF_CLOCK?: string
  AS_OF?: string
  /**
   * KV namespace for OTP / STK / signed-link rate-limit counters (B2.05).
   * Optional in unit tests that inject MemoryKv; production binds RATE_LIMIT_KV.
   */
  RATE_LIMIT_KV?: KVNamespace
  /** Supabase Send SMS Hook signing secret (`v1,whsec_…`). Worker secret. */
  SEND_SMS_HOOK_SECRET?: string
  /** Supabase Before User Created Hook signing secret. Worker secret. */
  BEFORE_USER_CREATED_HOOK_SECRET?: string
  /** Supabase Custom Access Token Hook signing secret. Worker secret. */
  CUSTOM_ACCESS_TOKEN_HOOK_SECRET?: string
  /** Africa's Talking credentials when SMS_MODE is not mock. Worker secrets. */
  AFRICAS_TALKING_API_KEY?: string
  AFRICAS_TALKING_USERNAME?: string
  AFRICAS_TALKING_FROM?: string
  /**
   * HMAC secret for signed bill links (B2.08 / §9.1). Worker secret via
   * `wrangler secret put` — never commit a real value.
   */
  INVOICE_LINK_SECRET?: string
  /** Absolute public origin for signed URLs in SMS (no trailing slash). */
  PUBLIC_BASE_URL?: string
  /** Optional TTL override in seconds (default 30 days). */
  INVOICE_LINK_TTL_SECONDS?: string
  /** M-Pesa Paybill shown on PDF / signed-link page (falls back to DARAJA_SHORTCODE). */
  MPESA_PAYBILL?: string
  /**
   * §12 operational alert channels (B2.10). Optional Worker secrets / vars.
   * Alert dispatch must not depend on Postgres.
   */
  RESEND_API_KEY?: string
  RESEND_FROM_EMAIL?: string
  ALERT_TO_EMAIL?: string
  ALERT_TO_SMS?: string
}
