import { createApp } from '../apps/api/src/index'
import worker from '../apps/api/src/index'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('api skeleton', () => {
  it('returns health without a database', async () => {
    const response = await createApp().request('http://127.0.0.1/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
  })

  it('rejects a cross-site write and allows a same-origin write to pass the guard', async () => {
    const app = createApp()
    const blocked = await app.request('http://swums.example/health', {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
    })
    expect(blocked.status).toBe(403)
    expect(await blocked.json()).toEqual({
      error: { code: 'CROSS_SITE_REJECTED', message: 'Cross-site writes are rejected' },
    })

    const sameOrigin = await app.request('http://swums.example/health', {
      method: 'POST',
      headers: { origin: 'http://swums.example' },
    })
    expect(sameOrigin.status).not.toBe(403)

    const read = await app.request('http://swums.example/health', {
      method: 'GET',
      headers: { origin: 'https://evil.example' },
    })
    expect(read.status).toBe(200)
  })

  it('dispatches inbox and DLQ by queue name and never uses waitUntil', () => {
    const source = readFileSync(new URL('../apps/api/src/index.ts', import.meta.url), 'utf8')
    expect(source).toContain('isMpesaInbox')
    expect(source).toContain('handleMpesaInbox')
    expect(source).toContain('isMpesaInboxDlq')
    expect(source).toContain('handleMpesaInboxDlq')
    expect(source).toContain('message.retry(')
    // Ack lives in inbox-consumer.ts / dlq.ts after success, not in the dispatcher.
    expect(source).not.toContain('.ack(')
    expect(source).not.toContain('waitUntil')
    expect(worker.queue).toBeTypeOf('function')
  })
})
