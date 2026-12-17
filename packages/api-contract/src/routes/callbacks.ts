import { createRoute, z } from '@hono/zod-openapi'
import { examplePathToken } from '../examples'
import { error, json, jsonBody, responses, security } from '../responses'

const tags = ['callbacks']

/**
 * Daraja callback bodies are stored raw in R2 before any validation beyond the
 * path token (spec §5.3). The request schemas below document the known fields;
 * the Worker still persists the raw body first.
 */
export const DarajaC2bConfirmationSchema = z
  .object({
    TransactionType: z.string().optional(),
    TransID: z.string(),
    TransTime: z.string().openapi({ description: 'YYYYMMDDHHmmss, parsed with +03:00 (spec §5.1).' }),
    TransAmount: z.string(),
    BusinessShortCode: z.string().optional(),
    BillRefNumber: z.string().optional(),
    InvoiceNumber: z.string().optional(),
    OrgAccountBalance: z.string().optional(),
    ThirdPartyTransID: z.string().optional(),
    MSISDN: z.string().optional(),
    FirstName: z.string().optional(),
    MiddleName: z.string().optional(),
    LastName: z.string().optional(),
  })
  .passthrough()
  .openapi('DarajaC2bConfirmation')

export const DarajaStkCallbackSchema = z
  .object({
    Body: z.object({
      stkCallback: z.object({
        MerchantRequestID: z.string(),
        CheckoutRequestID: z.string(),
        ResultCode: z.number().int(),
        ResultDesc: z.string(),
        CallbackMetadata: z
          .object({
            Item: z.array(
              z.object({
                Name: z.string(),
                Value: z.union([z.string(), z.number()]).optional(),
              }),
            ),
          })
          .optional(),
      }),
    }),
  })
  .passthrough()
  .openapi('DarajaStkCallback')

export const DarajaAckSchema = z
  .object({
    ResultCode: z.number().int(),
    ResultDesc: z.string(),
  })
  .openapi('DarajaAck')

export const DeliveryReportBodySchema = z
  .object({
    id: z.string(),
    status: z.string(),
    phoneNumber: z.string().optional(),
    networkCode: z.string().optional(),
    failureReason: z.string().optional(),
    retryCount: z.union([z.string(), z.number()]).optional(),
    /** Optional; Africa's Talking may omit. Stored on the Notification when present. */
    cost: z.string().optional(),
  })
  .passthrough()
  .openapi('DeliveryReportBody')

const PathTokenParams = z.object({
  token: z.string().min(16).openapi({
    description: 'Unguessable path token. Real value is a Worker secret (spec §9.3); never commit it.',
    example: examplePathToken,
  }),
})

const c2bExample = {
  TransactionType: 'Pay Bill',
  TransID: 'TESTTX0001',
  TransTime: '20270114093000',
  TransAmount: '3370.00',
  BusinessShortCode: '174379',
  BillRefNumber: 'H12',
  InvoiceNumber: '',
  OrgAccountBalance: '0.00',
  ThirdPartyTransID: '',
  MSISDN: '254700000001',
  FirstName: 'TEST',
}

const stkExample = {
  Body: {
    stkCallback: {
      MerchantRequestID: 'test-merchant-request',
      CheckoutRequestID: 'ws_CO_140120271234567890',
      ResultCode: 0,
      ResultDesc: 'The service request is processed successfully.',
      CallbackMetadata: {
        Item: [
          { Name: 'Amount', Value: 3370 },
          { Name: 'MpesaReceiptNumber', Value: 'TESTTX0001' },
          { Name: 'TransactionDate', Value: 20270114093000 },
          { Name: 'PhoneNumber', Value: 254700000001 },
        ],
      },
    },
  },
}

const dlrExample = {
  id: 'ATXid_test_0001',
  status: 'Success',
  phoneNumber: '+254700000001',
  networkCode: '63902',
  failureReason: '',
  retryCount: '0',
  cost: 'KES 0.8000',
}

const darajaOk = { ResultCode: 0, ResultDesc: 'Accepted' }

export const darajaC2bConfirmationRoute = createRoute({
  method: 'post',
  path: '/cb/daraja/c2b/{token}',
  operationId: 'darajaC2bConfirmation',
  summary:
    'C2B confirmation: write raw body to R2 then mpesa-inbox, both awaited, then ack. No Postgres on this path (INV-02).',
  tags,
  'x-swums-owner': 'B1.12',
  security: security.none,
  request: {
    params: PathTokenParams,
    body: jsonBody(DarajaC2bConfirmationSchema, c2bExample),
  },
  responses: responses(
    {
      200: json(DarajaAckSchema, 'Accepted after R2 and queue writes.', darajaOk),
      401: error('UNAUTHENTICATED: bad path token.'),
      503: error('SERVICE_UNAVAILABLE: R2 or queue write failed; return error, never success.'),
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

export const darajaStkCallbackRoute = createRoute({
  method: 'post',
  path: '/cb/daraja/stk/{token}',
  operationId: 'darajaStkCallback',
  summary: 'STK Push callback: same queue-first path as C2B (INV-02).',
  tags,
  'x-swums-owner': 'B1.12',
  security: security.none,
  request: {
    params: PathTokenParams,
    body: jsonBody(DarajaStkCallbackSchema, stkExample),
  },
  responses: responses(
    {
      200: json(DarajaAckSchema, 'Accepted after R2 and queue writes.', darajaOk),
      401: error('UNAUTHENTICATED: bad path token.'),
      503: error('SERVICE_UNAVAILABLE: R2 or queue write failed.'),
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

export const deliveryReportRoute = createRoute({
  method: 'post',
  path: '/cb/dlr/{token}',
  operationId: 'deliveryReport',
  summary:
    'Africa\'s Talking delivery report. The HTTP handler itself stamps delivered_at on first Success; never a queue consumer (INV-14). Production AT posts form-urlencoded; JSON is accepted in tests.',
  tags,
  'x-swums-owner': 'B2.03',
  security: security.none,
  request: {
    params: PathTokenParams,
    // OpenAPI documents JSON; the Worker also accepts form-urlencoded (AT) outside
    // this dual-schema validation path so form+JSON do not cross-validate.
    body: jsonBody(DeliveryReportBodySchema, dlrExample),
  },
  responses: responses(
    {
      200: {
        description:
          'Report stored, or unknown provider_message_id acknowledged idempotently (so AT does not retry forever).',
        content: { 'application/json': { schema: z.object({ ok: z.literal(true) }), example: { ok: true } } },
      },
      400: error('VALIDATION_FAILED: missing or invalid delivery-report body.'),
      401: error('UNAUTHENTICATED: bad path token.'),
      503: error('DATABASE_UNAVAILABLE: return 503 so Africa\'s Talking can retry.'),
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

export const callbacksRoutes = [darajaC2bConfirmationRoute, darajaStkCallbackRoute, deliveryReportRoute] as const
