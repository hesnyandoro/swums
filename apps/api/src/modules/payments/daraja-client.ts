/**
 * Daraja STK Push / STK Query client adapter (B1.16).
 *
 * - Injectable interface for production HTTP, sandbox, and test fakes.
 * - Zero hardcoded secrets: keys come from Worker secrets / test doubles.
 * - PAYMENTS_MODE selects the adapter (mock | daraja-sandbox | phase1-stub).
 */

import { kenyaMsisdnToDaraja, normalizeKenyaMsisdn } from './phone'

export type DarajaStkPushRequest = {
  amountKes: string
  /** Canonical +254[17]… or any accepted input form (normalised inside). */
  phone: string
  accountReference: string
  transactionDesc: string
  /** Absolute HTTPS callback URL registered with Daraja. */
  callbackUrl: string
  /** Idempotency / correlation aid for fakes (optional). */
  clientCorrelationId?: string
}

export type DarajaStkPushResult = {
  merchantRequestId: string
  checkoutRequestId: string
  responseCode: string
  responseDescription: string
  customerMessage: string
}

export type DarajaStkQueryRequest = {
  checkoutRequestId: string
}

/**
 * STK Query has no receipt (spec §5.3). Terminal results update the intent only.
 * resultCode 0 → success (CONFIRMING until a receipt callback lands).
 */
export type DarajaStkQueryResult = {
  merchantRequestId: string | null
  checkoutRequestId: string
  resultCode: number
  resultDesc: string
  /** True when Daraja says the prompt is still outstanding (keep PENDING). */
  stillPending: boolean
}

export interface DarajaStkClient {
  stkPush(request: DarajaStkPushRequest): Promise<DarajaStkPushResult>
  stkQuery(request: DarajaStkQueryRequest): Promise<DarajaStkQueryResult>
}

export class DarajaClientError extends Error {
  readonly code: string
  readonly transient: boolean

  constructor(message: string, options?: { code?: string; transient?: boolean; cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'DarajaClientError'
    this.code = options?.code ?? 'DARAJA_ERROR'
    this.transient = options?.transient ?? false
  }
}

/** Config for the real HTTP adapter. All secrets from env — never commit values. */
export type HttpDarajaConfig = {
  baseUrl: string
  consumerKey: string
  consumerSecret: string
  passkey: string
  shortcode: string
  /** Optional override for tests. */
  fetch?: typeof fetch
  /** Clock for password timestamp (YYYYMMDDHHmmss Africa/Nairobi). */
  now?: () => Date
}

type TokenCache = { accessToken: string; expiresAtMs: number }

/**
 * Production / sandbox HTTP client for Lipa Na Mpesa Online (STK Push) and Query.
 * Token is cached in memory for the Worker isolate lifetime.
 */
export class HttpDarajaStkClient implements DarajaStkClient {
  private token: TokenCache | null = null
  private readonly fetchImpl: typeof fetch
  private readonly now: () => Date

  constructor(private readonly config: HttpDarajaConfig) {
    this.fetchImpl = config.fetch ?? fetch
    this.now = config.now ?? (() => new Date())
  }

  async stkPush(request: DarajaStkPushRequest): Promise<DarajaStkPushResult> {
    const phone = kenyaMsisdnToDaraja(normalizeKenyaMsisdn(request.phone))
    const timestamp = nairobiTimestamp(this.now())
    const password = btoa(`${this.config.shortcode}${this.config.passkey}${timestamp}`)
    const token = await this.accessToken()

    const body = {
      BusinessShortCode: this.config.shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: request.amountKes,
      PartyA: phone,
      PartyB: this.config.shortcode,
      PhoneNumber: phone,
      CallBackURL: request.callbackUrl,
      AccountReference: request.accountReference.slice(0, 12),
      TransactionDesc: request.transactionDesc.slice(0, 13),
    }

    const response = await this.fetchImpl(`${this.config.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })

    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!response.ok || !json) {
      throw new DarajaClientError(`STK Push HTTP ${response.status}`, {
        code: 'STK_PUSH_HTTP',
        transient: response.status >= 500 || response.status === 429,
      })
    }

    const responseCode = String(json.ResponseCode ?? '')
    if (responseCode !== '0') {
      throw new DarajaClientError(
        String(json.ResponseDescription ?? json.errorMessage ?? 'STK Push rejected'),
        { code: `STK_PUSH_${responseCode || 'REJECTED'}`, transient: false },
      )
    }

    const checkoutRequestId = String(json.CheckoutRequestID ?? '')
    const merchantRequestId = String(json.MerchantRequestID ?? '')
    if (!checkoutRequestId) {
      throw new DarajaClientError('STK Push response missing CheckoutRequestID', {
        code: 'STK_PUSH_MALFORMED',
      })
    }

    return {
      merchantRequestId,
      checkoutRequestId,
      responseCode,
      responseDescription: String(json.ResponseDescription ?? ''),
      customerMessage: String(json.CustomerMessage ?? ''),
    }
  }

  async stkQuery(request: DarajaStkQueryRequest): Promise<DarajaStkQueryResult> {
    const timestamp = nairobiTimestamp(this.now())
    const password = btoa(`${this.config.shortcode}${this.config.passkey}${timestamp}`)
    const token = await this.accessToken()

    const response = await this.fetchImpl(`${this.config.baseUrl}/mpesa/stkpushquery/v1/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        BusinessShortCode: this.config.shortcode,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: request.checkoutRequestId,
      }),
    })

    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!response.ok || !json) {
      throw new DarajaClientError(`STK Query HTTP ${response.status}`, {
        code: 'STK_QUERY_HTTP',
        transient: response.status >= 500 || response.status === 429,
      })
    }

    const resultCodeRaw = json.ResultCode
    const resultCode =
      typeof resultCodeRaw === 'number'
        ? resultCodeRaw
        : typeof resultCodeRaw === 'string' && /^\d+$/.test(resultCodeRaw)
          ? Number(resultCodeRaw)
          : NaN
    if (!Number.isFinite(resultCode)) {
      throw new DarajaClientError('STK Query response missing ResultCode', {
        code: 'STK_QUERY_MALFORMED',
        transient: true,
      })
    }

    const resultDesc = String(json.ResultDesc ?? '')
    return {
      merchantRequestId: json.MerchantRequestID != null ? String(json.MerchantRequestID) : null,
      checkoutRequestId: String(json.CheckoutRequestID ?? request.checkoutRequestId),
      resultCode,
      resultDesc,
      stillPending: isDarajaStillPending(resultCode, resultDesc),
    }
  }

  private async accessToken(): Promise<string> {
    const cached = this.token
    if (cached && cached.expiresAtMs > Date.now() + 30_000) {
      return cached.accessToken
    }

    const basic = btoa(`${this.config.consumerKey}:${this.config.consumerSecret}`)
    const response = await this.fetchImpl(
      `${this.config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      { method: 'GET', headers: { Authorization: `Basic ${basic}` } },
    )
    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!response.ok || !json || typeof json.access_token !== 'string') {
      throw new DarajaClientError(`Daraja OAuth HTTP ${response.status}`, {
        code: 'DARAJA_OAUTH',
        transient: true,
      })
    }
    const expiresIn = Number(json.expires_in ?? 3599)
    this.token = {
      accessToken: json.access_token,
      expiresAtMs: Date.now() + Math.max(60, expiresIn) * 1000,
    }
    return this.token.accessToken
  }
}

/** ResultCode / ResultDesc heuristics for "still waiting for PIN". */
export function isDarajaStillPending(resultCode: number, resultDesc: string): boolean {
  if (resultCode === 0) return false
  // 1032 = cancelled by user; other small codes are terminal failures.
  if (resultCode === 1032) return false
  const desc = resultDesc.toLowerCase()
  if (desc.includes('being processed') || desc.includes('in progress') || desc.includes('pending')) {
    return true
  }
  // 4999 and similar "transaction is being processed" style codes.
  if (resultCode === 4999 || resultCode === 500.001 || resultCode === 1037) {
    // 1037 is often timeout waiting for user — treat as terminal failed below in mapping.
    if (resultCode === 1037) return false
    return true
  }
  return false
}

/** Map Daraja result to payment_intents.status (no payment created from Query). */
export function mapDarajaResultToIntentStatus(
  resultCode: number,
): 'SUCCESS' | 'FAILED' | 'CANCELLED' {
  if (resultCode === 0) return 'SUCCESS'
  if (resultCode === 1032) return 'CANCELLED'
  return 'FAILED'
}

/** YYYYMMDDHHmmss in Africa/Nairobi (Daraja password timestamp). */
export function nairobiTimestamp(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}${get('month')}${get('day')}${get('hour')}${get('minute')}${get('second')}`
}

export type FakeDarajaStkOptions = {
  /** Fixed checkout / merchant ids, or a factory. */
  nextPush?: (request: DarajaStkPushRequest) => DarajaStkPushResult | Promise<DarajaStkPushResult>
  nextQuery?: (
    request: DarajaStkQueryRequest,
  ) => DarajaStkQueryResult | Promise<DarajaStkQueryResult>
  /** Default query behaviour when nextQuery is unset: still pending. */
  defaultQueryResultCode?: number
}

/**
 * Deterministic fake for PAYMENTS_MODE=mock / phase1-stub and unit tests.
 * No network. No secrets.
 */
export class FakeDarajaStkClient implements DarajaStkClient {
  readonly pushes: DarajaStkPushRequest[] = []
  readonly queries: DarajaStkQueryRequest[] = []
  private seq = 0
  /** CheckoutRequestID → last programmed query result. */
  private readonly queryByCheckout = new Map<string, DarajaStkQueryResult>()

  constructor(private readonly options: FakeDarajaStkOptions = {}) {}

  /** Program the next Query response for a checkout id (tests). */
  setQueryResult(checkoutRequestId: string, result: Omit<DarajaStkQueryResult, 'checkoutRequestId'>): void {
    this.queryByCheckout.set(checkoutRequestId, {
      ...result,
      checkoutRequestId,
    })
  }

  async stkPush(request: DarajaStkPushRequest): Promise<DarajaStkPushResult> {
    this.pushes.push(request)
    if (this.options.nextPush) {
      return this.options.nextPush(request)
    }
    this.seq += 1
    const suffix = String(this.seq).padStart(4, '0')
    const correlation = (request.clientCorrelationId ?? 'fake').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)
    return {
      merchantRequestId: `mr-${correlation || 'stk'}-${suffix}`,
      checkoutRequestId: `ws_CO_fake_${correlation || 'stk'}_${suffix}`,
      responseCode: '0',
      responseDescription: 'Success. Request accepted for processing',
      customerMessage: 'Success. Request accepted for processing',
    }
  }

  async stkQuery(request: DarajaStkQueryRequest): Promise<DarajaStkQueryResult> {
    this.queries.push(request)
    if (this.options.nextQuery) {
      return this.options.nextQuery(request)
    }
    const programmed = this.queryByCheckout.get(request.checkoutRequestId)
    if (programmed) return programmed

    const code = this.options.defaultQueryResultCode ?? 4999
    const desc =
      code === 0
        ? 'The service request is processed successfully.'
        : 'The transaction is being processed'
    return {
      merchantRequestId: null,
      checkoutRequestId: request.checkoutRequestId,
      resultCode: code,
      resultDesc: desc,
      stillPending: isDarajaStillPending(code, desc),
    }
  }
}

export type PaymentsMode = 'mock' | 'daraja-sandbox' | 'phase1-stub'

export type DarajaEnv = {
  PAYMENTS_MODE: string
  DARAJA_CONSUMER_KEY?: string
  DARAJA_CONSUMER_SECRET?: string
  DARAJA_PASSKEY?: string
  DARAJA_SHORTCODE?: string
  DARAJA_BASE_URL?: string
  DARAJA_STK_CALLBACK_URL?: string
}

/**
 * Select the STK client from PAYMENTS_MODE.
 * mock / phase1-stub → FakeDarajaStkClient (no secrets required).
 * daraja-sandbox → HttpDarajaStkClient (requires Worker secrets).
 */
export function createDarajaStkClient(
  env: DarajaEnv,
  options?: { fake?: FakeDarajaStkClient; fetch?: typeof fetch; now?: () => Date },
): DarajaStkClient {
  const mode = (env.PAYMENTS_MODE ?? 'mock').trim().toLowerCase() as PaymentsMode | string
  if (mode === 'mock' || mode === 'phase1-stub') {
    return options?.fake ?? new FakeDarajaStkClient()
  }
  if (mode === 'daraja-sandbox') {
    const consumerKey = env.DARAJA_CONSUMER_KEY?.trim()
    const consumerSecret = env.DARAJA_CONSUMER_SECRET?.trim()
    const passkey = env.DARAJA_PASSKEY?.trim()
    const shortcode = env.DARAJA_SHORTCODE?.trim()
    if (!consumerKey || !consumerSecret || !passkey || !shortcode) {
      throw new DarajaClientError(
        'daraja-sandbox requires DARAJA_CONSUMER_KEY, DARAJA_CONSUMER_SECRET, DARAJA_PASSKEY, DARAJA_SHORTCODE',
        { code: 'DARAJA_CONFIG' },
      )
    }
    return new HttpDarajaStkClient({
      baseUrl: (env.DARAJA_BASE_URL?.trim() || 'https://sandbox.safaricom.co.ke').replace(/\/$/, ''),
      consumerKey,
      consumerSecret,
      passkey,
      shortcode,
      fetch: options?.fetch,
      now: options?.now,
    })
  }
  throw new DarajaClientError(`Unknown PAYMENTS_MODE '${env.PAYMENTS_MODE}'`, {
    code: 'DARAJA_CONFIG',
  })
}

export function resolveStkCallbackUrl(env: DarajaEnv & { DARAJA_STK_CALLBACK_TOKEN?: string }): string {
  const explicit = env.DARAJA_STK_CALLBACK_URL?.trim()
  if (explicit) return explicit
  throw new DarajaClientError('DARAJA_STK_CALLBACK_URL is required for live STK Push', {
    code: 'DARAJA_CONFIG',
  })
}
