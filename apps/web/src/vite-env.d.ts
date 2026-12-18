/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string
  /** Set to "true" in local dev to answer API calls with the contract MSW handlers. Ignored in production builds. */
  readonly VITE_API_MOCKS?: string
  /** Reader offline dev. Live /read/api/* unless this is "true". Ignored in production builds. */
  readonly VITE_USE_MOCKS?: string
  /** "supabase" selects the phone OTP client. Anything else, including unset, is the fake adapter (test/CI). */
  readonly VITE_CUSTOMER_AUTH_ADAPTER?: string
  /** Public Supabase project URL. Required only when the adapter is supabase. */
  readonly VITE_SUPABASE_URL?: string
  /** Public Supabase anon key. Never a service-role key. */
  readonly VITE_SUPABASE_ANON_KEY?: string
  /** "false" matches RESIDENT_SIGNIN_ENABLED=false and shows Sign-in not available. */
  readonly VITE_RESIDENT_SIGNIN_ENABLED?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
