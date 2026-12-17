/**
 * Injectable SMS sender for the Send SMS Auth hook (B2.05 / spec §9.1).
 * OTP is sent inline (Supabase's 5 s budget), not through a Cloudflare Queue.
 * Tests and CI use {@link FakeSmsSender}; production uses Africa's Talking.
 */

export type SendOtpSmsInput = {
  /** Canonical +254… phone. */
  phone: string
  /** Six-digit OTP from Supabase — never logged. */
  otp: string
  /** Estate display name in the SMS body. */
  estateName?: string
}

export type SendOtpSmsResult = {
  providerMessageId: string
  /** Africa's Talking send status code when known (100/101/102 success). */
  providerStatusCode?: string
}

export interface SmsSender {
  sendOtp(input: SendOtpSmsInput): Promise<SendOtpSmsResult>
}

export class SmsSendError extends Error {
  readonly code = 'SERVICE_UNAVAILABLE' as const
  readonly retryAfterSeconds: number

  constructor(message: string, retryAfterSeconds = 30) {
    super(message)
    this.name = 'SmsSendError'
    this.retryAfterSeconds = retryAfterSeconds
  }
}

const DEFAULT_ESTATE = 'Syokimau Estate'

export function formatOtpSms(otp: string, estateName = DEFAULT_ESTATE): string {
  return `${estateName} code ${otp}. Valid 5 min. Never share it.`
}

/** Records sends in memory; never calls a network. Default for tests and SMS_MODE=mock. */
export class FakeSmsSender implements SmsSender {
  readonly sent: SendOtpSmsInput[] = []
  failNextWith: Error | null = null

  async sendOtp(input: SendOtpSmsInput): Promise<SendOtpSmsResult> {
    if (this.failNextWith) {
      const error = this.failNextWith
      this.failNextWith = null
      throw error
    }
    this.sent.push({ ...input })
    return {
      providerMessageId: `fake-sms-${this.sent.length}`,
      providerStatusCode: '101',
    }
  }
}

export type AfricasTalkingConfig = {
  apiKey: string
  username: string
  /** Optional sender / shortcode from secrets (spec §5.5). */
  from?: string
  /** Override for tests. */
  fetchImpl?: typeof fetch
  /** Request timeout in ms (spec: 3 s). */
  timeoutMs?: number
}

/**
 * Africa's Talking REST SMS. Lives behind the SmsSender interface so CI never
 * needs a live key. Not used when SMS_MODE=mock.
 */
export class AfricasTalkingSmsSender implements SmsSender {
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(private readonly config: AfricasTalkingConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch
    this.timeoutMs = config.timeoutMs ?? 3_000
  }

  async sendOtp(input: SendOtpSmsInput): Promise<SendOtpSmsResult> {
    const message = formatOtpSms(input.otp, input.estateName)
    const body = new URLSearchParams({
      username: this.config.username,
      to: input.phone,
      message,
    })
    if (this.config.from) {
      body.set('from', this.config.from)
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImpl('https://api.africastalking.com/version1/messaging', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          apiKey: this.config.apiKey,
        },
        body,
        signal: controller.signal,
      })
      if (!response.ok) {
        throw new SmsSendError(`Africa's Talking HTTP ${response.status}`, 30)
      }
      const json = (await response.json()) as {
        SMSMessageData?: {
          Recipients?: Array<{ statusCode?: number; messageId?: string; status?: string }>
        }
      }
      const recipient = json.SMSMessageData?.Recipients?.[0]
      const statusCode = recipient?.statusCode
      // 100 / 101 / 102 are accepted (spec §5.5).
      if (statusCode !== undefined && statusCode !== 100 && statusCode !== 101 && statusCode !== 102) {
        throw new SmsSendError(
          `Africa's Talking rejected send (status ${statusCode})`,
          60,
        )
      }
      return {
        providerMessageId: recipient?.messageId ?? `at-${Date.now()}`,
        providerStatusCode: statusCode !== undefined ? String(statusCode) : undefined,
      }
    } catch (error) {
      if (error instanceof SmsSendError) throw error
      throw new SmsSendError("Africa's Talking request failed", 30)
    } finally {
      clearTimeout(timer)
    }
  }
}

export function resolveSmsSender(env: {
  SMS_MODE?: string
  AFRICAS_TALKING_API_KEY?: string
  AFRICAS_TALKING_USERNAME?: string
  AFRICAS_TALKING_FROM?: string
}): SmsSender {
  if ((env.SMS_MODE ?? 'mock').toLowerCase() === 'mock') {
    return new FakeSmsSender()
  }
  const apiKey = env.AFRICAS_TALKING_API_KEY
  const username = env.AFRICAS_TALKING_USERNAME
  if (!apiKey || !username) {
    throw new Error('AFRICAS_TALKING_API_KEY and AFRICAS_TALKING_USERNAME are required when SMS_MODE is live')
  }
  return new AfricasTalkingSmsSender({
    apiKey,
    username,
    from: env.AFRICAS_TALKING_FROM,
  })
}
