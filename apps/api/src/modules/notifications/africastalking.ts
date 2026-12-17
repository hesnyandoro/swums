/**
 * Africa's Talking SMS client adapter (B2.02).
 *
 * - Injectable interface for production HTTP and deterministic test fakes.
 * - Zero hardcoded secrets: username/apiKey come from Worker secrets / env.
 * - SMS_MODE selects the adapter (mock | africastalking).
 */

export type AfricasTalkingSendRequest = {
  /** Canonical +254[17]… destination. */
  to: string
  message: string
  /** Optional correlation for fakes / logs (notification id). */
  correlationId?: string
}

export type AfricasTalkingSendResult = {
  providerMessageId: string
  /** Africa's Talking statusCode (e.g. 100, 101, 402). */
  statusCode: number
  status: string
  cost: string | null
}

export interface AfricasTalkingSmsClient {
  send(request: AfricasTalkingSendRequest): Promise<AfricasTalkingSendResult>
}

export class AfricasTalkingError extends Error {
  readonly code: string
  /** Transient failures should be retried with backoff; permanent mark FAILED. */
  readonly transient: boolean
  readonly statusCode: number | null

  constructor(
    message: string,
    options?: { code?: string; transient?: boolean; statusCode?: number | null; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'AfricasTalkingError'
    this.code = options?.code ?? 'AT_ERROR'
    this.transient = options?.transient ?? false
    this.statusCode = options?.statusCode ?? null
  }
}

/** Config for the live HTTP adapter. Secrets from env — never commit values. */
export type HttpAfricasTalkingConfig = {
  apiKey: string
  username: string
  /** Optional registered sender / shortcode; omit to use AT default. */
  from?: string
  baseUrl?: string
  fetch?: typeof fetch
}

type AtRecipient = {
  statusCode?: number
  number?: string
  status?: string
  cost?: string
  messageId?: string
}

type AtResponse = {
  SMSMessageData?: {
    Message?: string
    Recipients?: AtRecipient[]
  }
}

/**
 * Permanent Africa's Talking send status codes (do not retry).
 * 402 InvalidSenderId is the common Safaricom rejection on the default sender.
 */
export function isPermanentAtStatusCode(statusCode: number): boolean {
  return statusCode === 401 || statusCode === 402 || statusCode === 403 || statusCode === 404 || statusCode === 409
}

/**
 * Success / accepted send codes (Processed / Sent / Queued).
 * Spec §12 treats 100, 101 and 102 as non-alertable; anything else alerts.
 */
export function isSuccessAtStatusCode(statusCode: number): boolean {
  return statusCode === 100 || statusCode === 101 || statusCode === 102
}

/**
 * Live HTTP client for Africa's Talking SMS.
 * Form-encoded POST to /version1/messaging (spec §5.5).
 */
export class HttpAfricasTalkingSmsClient implements AfricasTalkingSmsClient {
  private readonly fetchImpl: typeof fetch
  private readonly baseUrl: string

  constructor(private readonly config: HttpAfricasTalkingConfig) {
    this.fetchImpl = config.fetch ?? fetch
    this.baseUrl = (config.baseUrl ?? 'https://api.africastalking.com').replace(/\/$/, '')
  }

  async send(request: AfricasTalkingSendRequest): Promise<AfricasTalkingSendResult> {
    const body = new URLSearchParams()
    body.set('username', this.config.username)
    body.set('to', request.to)
    body.set('message', request.message)
    if (this.config.from) body.set('from', this.config.from)

    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}/version1/messaging`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          apiKey: this.config.apiKey,
        },
        body,
      })
    } catch (cause) {
      throw new AfricasTalkingError('Africa\'s Talking request failed', {
        code: 'AT_NETWORK',
        transient: true,
        cause,
      })
    }

    if (response.status >= 500) {
      throw new AfricasTalkingError(`Africa's Talking HTTP ${response.status}`, {
        code: 'AT_HTTP',
        transient: true,
        statusCode: response.status,
      })
    }
    if (response.status === 429) {
      throw new AfricasTalkingError('Africa\'s Talking rate limited', {
        code: 'AT_RATE_LIMIT',
        transient: true,
        statusCode: 429,
      })
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new AfricasTalkingError(`Africa's Talking HTTP ${response.status}: ${text.slice(0, 200)}`, {
        code: 'AT_HTTP',
        transient: response.status >= 500,
        statusCode: response.status,
      })
    }

    let payload: AtResponse
    try {
      payload = (await response.json()) as AtResponse
    } catch (cause) {
      throw new AfricasTalkingError('Africa\'s Talking response was not JSON', {
        code: 'AT_PARSE',
        transient: true,
        cause,
      })
    }

    const recipient = payload.SMSMessageData?.Recipients?.[0]
    if (!recipient || recipient.statusCode === undefined || recipient.statusCode === null) {
      throw new AfricasTalkingError('Africa\'s Talking response missing recipient statusCode', {
        code: 'AT_PARSE',
        transient: true,
      })
    }
    const statusCode = recipient.statusCode

    if (!isSuccessAtStatusCode(statusCode)) {
      throw new AfricasTalkingError(
        recipient.status ?? `Africa's Talking statusCode ${statusCode}`,
        {
          code: 'AT_SEND',
          transient: !isPermanentAtStatusCode(statusCode),
          statusCode,
        },
      )
    }

    const messageId = recipient.messageId?.trim()
    if (!messageId) {
      throw new AfricasTalkingError('Africa\'s Talking success without messageId', {
        code: 'AT_PARSE',
        transient: true,
        statusCode,
      })
    }

    return {
      providerMessageId: messageId,
      statusCode,
      status: recipient.status ?? 'Success',
      cost: recipient.cost ?? null,
    }
  }
}

export type FakeAfricasTalkingOptions = {
  /** Override the next send (success or throw). */
  nextSend?: (request: AfricasTalkingSendRequest) => Promise<AfricasTalkingSendResult>
  /** Default statusCode for successful sends. */
  defaultStatusCode?: number
}

/** Deterministic mock for tests and CI (SMS_MODE=mock). */
export class FakeAfricasTalkingSmsClient implements AfricasTalkingSmsClient {
  readonly sends: AfricasTalkingSendRequest[] = []
  private seq = 0
  private options: FakeAfricasTalkingOptions

  constructor(options: FakeAfricasTalkingOptions = {}) {
    this.options = options
  }

  /** Replace programmed behaviour mid-test. */
  setOptions(options: FakeAfricasTalkingOptions): void {
    this.options = options
  }

  clear(): void {
    this.sends.length = 0
    this.seq = 0
  }

  async send(request: AfricasTalkingSendRequest): Promise<AfricasTalkingSendResult> {
    this.sends.push(request)
    if (this.options.nextSend) {
      return this.options.nextSend(request)
    }
    this.seq += 1
    const suffix = String(this.seq).padStart(4, '0')
    const correlation = (request.correlationId ?? 'fake').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)
    return {
      providerMessageId: `ATXid_fake_${correlation || 'sms'}_${suffix}`,
      statusCode: this.options.defaultStatusCode ?? 101,
      status: 'Success',
      cost: 'KES 0.8000',
    }
  }
}

export type SmsMode = 'mock' | 'africastalking'

export type SmsEnv = {
  SMS_MODE: string
  AT_API_KEY?: string
  AT_USERNAME?: string
  AT_SENDER?: string
  AT_BASE_URL?: string
}

/**
 * Select the SMS client from SMS_MODE.
 * mock → FakeAfricasTalkingSmsClient (no secrets).
 * africastalking → HttpAfricasTalkingSmsClient (requires Worker secrets).
 */
export function createAfricasTalkingSmsClient(
  env: SmsEnv,
  options?: { fake?: FakeAfricasTalkingSmsClient; fetch?: typeof fetch },
): AfricasTalkingSmsClient {
  const mode = (env.SMS_MODE ?? 'mock').trim().toLowerCase() as SmsMode | string
  if (mode === 'mock') {
    return options?.fake ?? new FakeAfricasTalkingSmsClient()
  }
  if (mode === 'africastalking') {
    const apiKey = env.AT_API_KEY?.trim()
    const username = env.AT_USERNAME?.trim()
    if (!apiKey || !username) {
      throw new AfricasTalkingError(
        'africastalking mode requires AT_API_KEY and AT_USERNAME Worker secrets',
        { code: 'AT_CONFIG' },
      )
    }
    return new HttpAfricasTalkingSmsClient({
      apiKey,
      username,
      from: env.AT_SENDER?.trim() || undefined,
      baseUrl: env.AT_BASE_URL?.trim() || undefined,
      fetch: options?.fetch,
    })
  }
  throw new AfricasTalkingError(`Unknown SMS_MODE '${env.SMS_MODE}'`, { code: 'AT_CONFIG' })
}
