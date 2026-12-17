export {
  FakeCustomerPhoneLookup,
  PostgresCustomerPhoneLookup,
  tryNormalizeKenyaPhone,
  type ActiveCustomerByPhone,
  type CustomerPhoneLookup,
} from './customers'
export {
  handleBeforeUserCreatedHook,
  handleCustomAccessTokenHook,
  handleSendSmsHook,
  isResidentSignInEnabledFromEnv,
  resolveClientIp,
  type CustomAccessTokenClaims,
  type HookDeps,
  type HookHttpResult,
} from './hooks'
export { isResidentSignInEnabled } from './resident-signin'
export {
  authHookImplementations,
  createAuthHookImplementations,
  type AuthHookRouteDeps,
} from './routes'
export {
  AfricasTalkingSmsSender,
  FakeSmsSender,
  formatOtpSms,
  resolveSmsSender,
  SmsSendError,
  type SendOtpSmsInput,
  type SendOtpSmsResult,
  type SmsSender,
} from './sms'
export {
  assertWebhookSignature,
  decodeWebhookSecret,
  signStandardWebhook,
  TEST_HOOK_SECRET,
  verifyStandardWebhook,
  WebhookVerificationError,
  type WebhookHeaders,
} from './webhook'
