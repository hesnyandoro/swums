/// <reference types="@cloudflare/workers-types" />

import type { MpesaInboxMessage } from './modules/payments/inbox'

export interface Env {
  /**
   * Present for modules that need Postgres. Callback handlers (INV-02) must
   * never read this binding on the request path.
   */
  HYPERDRIVE: Hyperdrive
  OBJECTS: R2Bucket
  MPESA_INBOX: Queue<MpesaInboxMessage>
  /** Unguessable path token for POST /cb/daraja/c2b/{token}. Worker secret. */
  DARAJA_C2B_CALLBACK_TOKEN: string
  /** Unguessable path token for POST /cb/daraja/stk/{token}. Worker secret. */
  DARAJA_STK_CALLBACK_TOKEN: string
}
