/**
 * Cloudflare Access answers an expired /read/api/* call with a redirect or an
 * HTML login page (spec §8.1, §9.1). JSON errors are a different case.
 */
export interface SessionProbe {
  redirected: boolean
  status: number
  type: string
  headers: { get(name: string): string | null }
}

export function isExpiredSession(response: SessionProbe, body: string): boolean {
  if (response.redirected || response.type === 'opaqueredirect') return true
  if (response.status >= 300 && response.status < 400) return true
  if (response.status === 401) return true
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.toLowerCase().includes('text/html')) return true
  return /^\s*<(?:!doctype|html)\b/i.test(body)
}
