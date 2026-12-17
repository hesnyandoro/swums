/// <reference types="@cloudflare/workers-types" />

export interface Env {
  HYPERDRIVE: Hyperdrive
  OBJECTS: R2Bucket
  MPESA_INBOX: Queue
}
