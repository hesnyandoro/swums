/**
 * RESIDENT_SIGNIN_ENABLED kill switch (spec §9.1).
 * When off: reject resident OTP / portal / custom-claims paths cleanly.
 * Staff Cloudflare Access is never gated by this flag.
 */

export function isResidentSignInEnabled(value: string | undefined | null): boolean {
  if (value === undefined || value === null) return false
  return value.trim().toLowerCase() === 'true'
}
