import { errorEnvelope, errorStatus, type ErrorCode, type ErrorEnvelope } from '@swums/api-contract'

export function jsonError(code: ErrorCode, message: string): Response {
  const body: ErrorEnvelope = errorEnvelope(code, message)
  return Response.json(body, { status: errorStatus(code) })
}

export function bearerToken(authorization: string | undefined): string | null {
  if (!authorization) return null
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim())
  return match?.[1] ?? null
}
