/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string
  /** Set to "true" in local dev to answer API calls with the contract MSW handlers. Ignored in production builds. */
  readonly VITE_API_MOCKS?: string
  /** Reader offline dev. Live /read/api/* unless this is "true". Ignored in production builds. */
  readonly VITE_USE_MOCKS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
