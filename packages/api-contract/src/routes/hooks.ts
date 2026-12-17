import { createRoute, z } from '@hono/zod-openapi'
import { PhoneSchema, TimestampSchema, UuidSchema } from '../common'
import { error, jsonBody, responses, security } from '../responses'
import { ids } from '../examples'

const tags = ['hooks']

/**
 * Supabase Auth hook payloads (spec §9.1). Shapes follow Supabase's published
 * Send SMS and Before User Created hook docs; SWUMS never stores the OTP.
 */
export const HookMetadataSchema = z
  .object({
    uuid: UuidSchema,
    time: TimestampSchema,
    name: z.string(),
    ip_address: z.string().optional(),
  })
  .openapi('HookMetadata')

export const HookUserSchema = z
  .object({
    id: UuidSchema,
    aud: z.string(),
    role: z.string(),
    email: z.string().optional(),
    phone: z.string(),
    app_metadata: z.record(z.string(), z.unknown()).optional(),
    user_metadata: z.record(z.string(), z.unknown()).optional(),
    is_anonymous: z.boolean().optional(),
  })
  .openapi('HookUser')

export const SendSmsHookBodySchema = z
  .object({
    user: HookUserSchema,
    sms: z.object({ otp: z.string().min(4).max(10) }),
  })
  .openapi('SendSmsHookBody')

export const BeforeUserCreatedBodySchema = z
  .object({
    metadata: HookMetadataSchema,
    user: HookUserSchema,
  })
  .openapi('BeforeUserCreatedBody')

export const HookErrorSchema = z
  .object({
    error: z.object({
      http_code: z.number().int(),
      message: z.string(),
    }),
  })
  .openapi('HookError')

const sendSmsExample = {
  user: {
    id: ids.supabaseUser,
    aud: 'authenticated',
    role: 'authenticated',
    email: '',
    phone: '+254700000001',
    app_metadata: { provider: 'phone', providers: ['phone'] },
    user_metadata: {},
    is_anonymous: false,
  },
  sms: { otp: '123456' },
}

const beforeUserExample = {
  metadata: {
    uuid: '8b34dcdd-9df1-4c10-850a-b3277c653040',
    time: '2027-01-14T09:00:00+03:00',
    name: 'before-user-created',
    ip_address: '127.0.0.1',
  },
  user: {
    id: ids.supabaseUser,
    aud: 'authenticated',
    role: '',
    email: '',
    phone: '+254700000001',
    app_metadata: { provider: 'phone', providers: ['phone'] },
    user_metadata: {},
    is_anonymous: false,
  },
}

export const sendSmsHookRoute = createRoute({
  method: 'post',
  path: '/hooks/send-sms',
  operationId: 'sendSmsHook',
  summary:
    'Supabase Send SMS Hook: verify signature, check active Customer phone, rate-limit, send OTP inline within 5 s (spec §9.1).',
  tags,
  'x-swums-owner': 'B2.05',
  security: security.supabaseHook,
  request: { body: jsonBody(SendSmsHookBodySchema, sendSmsExample) },
  responses: responses(
    {
      200: {
        description: 'OTP sent (empty body).',
        content: { 'application/json': { schema: z.object({}).strict() } },
      },
      400: {
        description: 'Unknown phone or bad payload.',
        content: { 'application/json': { schema: HookErrorSchema } },
      },
      401: error('UNAUTHENTICATED: invalid Standard Webhooks signature.'),
      429: error('RATE_LIMITED: OTP per-phone / per-IP ceiling; Retry-After set.'),
      503: error(
        "SIGNIN_DISABLED when RESIDENT_SIGNIN_ENABLED is off; SERVICE_UNAVAILABLE when Africa's Talking fails (Retry-After set).",
      ),
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

export const beforeUserCreatedHookRoute = createRoute({
  method: 'post',
  path: '/hooks/before-user-created',
  operationId: 'beforeUserCreatedHook',
  summary: 'Reject any phone not on an active Customer record (spec §9.1).',
  tags,
  'x-swums-owner': 'B2.05',
  security: security.supabaseHook,
  request: { body: jsonBody(BeforeUserCreatedBodySchema, beforeUserExample) },
  responses: responses(
    {
      200: {
        description: 'Allow signup.',
        content: { 'application/json': { schema: z.object({}).strict() } },
      },
      204: { description: 'Allow signup (no body).' },
      400: {
        description: 'Phone not on an active Customer.',
        content: {
          'application/json': {
            schema: HookErrorSchema,
            example: { error: { http_code: 400, message: 'Phone is not registered for this estate.' } },
          },
        },
      },
      401: error('UNAUTHENTICATED: invalid Standard Webhooks signature.'),
      503: error('SIGNIN_DISABLED: RESIDENT_SIGNIN_ENABLED is off.'),
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

/**
 * Supabase Custom Access Token Hook payload (spec §9.1 / D7).
 * SWUMS adds customer_id, account_ids and swums_role=RESIDENT under app_metadata.
 * Portal middleware still resolves customer_id from CustomerIdentity (never trusts the token alone).
 */
export const CustomAccessTokenBodySchema = z
  .object({
    user_id: UuidSchema,
    claims: z
      .object({
        aud: z.string(),
        exp: z.number().int(),
        iat: z.number().int(),
        sub: UuidSchema,
        email: z.string().optional(),
        phone: z.string().optional(),
        app_metadata: z.record(z.string(), z.unknown()).optional(),
        user_metadata: z.record(z.string(), z.unknown()).optional(),
        role: z.string(),
        aal: z.string().optional(),
        amr: z.array(z.unknown()).optional(),
        session_id: z.string().optional(),
        is_anonymous: z.boolean().optional(),
      })
      .passthrough(),
    authentication_method: z.string(),
  })
  .openapi('CustomAccessTokenBody')

export const CustomAccessTokenResponseSchema = z
  .object({
    claims: z.record(z.string(), z.unknown()),
  })
  .openapi('CustomAccessTokenResponse')

const customAccessTokenExample = {
  user_id: ids.supabaseUser,
  claims: {
    aud: 'authenticated',
    exp: 1_800_000_000,
    iat: 1_799_996_400,
    sub: ids.supabaseUser,
    email: '',
    phone: '+254700000001',
    app_metadata: { provider: 'phone', providers: ['phone'] },
    user_metadata: {},
    role: 'authenticated',
    aal: 'aal1',
    amr: [{ method: 'otp', timestamp: 1_799_996_400 }],
    session_id: '4b938a09-5372-4177-a314-cfa292099ea2',
    is_anonymous: false,
  },
  authentication_method: 'otp',
}

export const customAccessTokenHookRoute = createRoute({
  method: 'post',
  path: '/hooks/custom-access-token',
  operationId: 'customAccessTokenHook',
  summary:
    'Enrich the resident access token with customer_id, account_ids (D7) and swums_role RESIDENT (spec §9.1).',
  tags,
  'x-swums-owner': 'B2.05',
  security: security.supabaseHook,
  request: { body: jsonBody(CustomAccessTokenBodySchema, customAccessTokenExample) },
  responses: responses(
    {
      200: {
        description: 'Updated claims for Supabase Auth to mint.',
        content: {
          'application/json': {
            schema: CustomAccessTokenResponseSchema,
            example: {
              claims: {
                ...customAccessTokenExample.claims,
                app_metadata: {
                  provider: 'phone',
                  providers: ['phone'],
                  swums_role: 'RESIDENT',
                  customer_id: ids.customer,
                  account_ids: [ids.account],
                },
              },
            },
          },
        },
      },
      400: {
        description: 'Bad payload.',
        content: { 'application/json': { schema: HookErrorSchema } },
      },
      401: error('UNAUTHENTICATED: invalid Standard Webhooks signature.'),
      403: {
        description: 'Resident sign-in disabled or phone not allowed.',
        content: { 'application/json': { schema: HookErrorSchema } },
      },
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

/** Kept so OpenAPI documents the phone format used by both hooks. */
export const HookPhoneRef = PhoneSchema

export const hooksRoutes = [
  sendSmsHookRoute,
  beforeUserCreatedHookRoute,
  customAccessTokenHookRoute,
] as const
