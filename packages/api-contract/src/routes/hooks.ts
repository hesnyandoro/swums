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
      429: error('RATE_LIMITED.'),
      503: error('SERVICE_UNAVAILABLE: Africa\'s Talking failed; Retry-After set.'),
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
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

/** Kept so OpenAPI documents the phone format used by both hooks. */
export const HookPhoneRef = PhoneSchema

export const hooksRoutes = [sendSmsHookRoute, beforeUserCreatedHookRoute] as const
