import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { assertQueueConfig, loadPolicy } from '../scripts/queue-policy'

const toml = readFileSync(new URL('../apps/api/wrangler.toml', import.meta.url), 'utf8')
const policy = loadPolicy(readFileSync(new URL('../apps/api/queue-policy.json', import.meta.url), 'utf8'))

describe('INV-03 queue config guard', () => {
  it('accepts the committed wrangler config and queue policy', () => {
    expect(() => assertQueueConfig(toml, policy)).not.toThrow()
  })

  it('rejects max_retries other than 100', () => {
    const bad = toml.replace('max_retries = 100', 'max_retries = 3')
    expect(() => assertQueueConfig(bad, policy)).toThrow(/max_retries/)
  })

  it('rejects a renamed dead-letter queue', () => {
    const bad = toml.replaceAll('mpesa-inbox-dlq', 'mpesa-inbox-other')
    expect(() => assertQueueConfig(bad, policy)).toThrow(/dead letter|dead_letter|INV-03/)
  })

  it('rejects retention other than 14 days', () => {
    const bad = {
      ...policy,
      inbox: { ...policy.inbox, messageRetentionSeconds: 86_400 },
    }
    expect(() => assertQueueConfig(toml, bad)).toThrow(/1209600/)
  })

  it('rejects production workers_dev or preview URLs left on', () => {
    expect(() => assertQueueConfig(toml.replace('workers_dev = false', 'workers_dev = true'), policy)).toThrow(
      /workers_dev/,
    )
    expect(() => assertQueueConfig(toml.replace('preview_urls = false', 'preview_urls = true'), policy)).toThrow(
      /preview_urls/,
    )
  })

  it('rejects an extra queue', () => {
    const bad = `${toml}\n[[queues.consumers]]\nqueue = "sms-outbox"\nmax_retries = 100\ndead_letter_queue = "mpesa-inbox-dlq"\n`
    expect(() => assertQueueConfig(bad, policy)).toThrow(/unexpected queue|expected inbox and DLQ/)
  })

  it('rejects a nested dead_letter_queue on the DLQ consumer', () => {
    const bad = toml.replace(
      /queue = "mpesa-inbox-dlq"\nmax_batch_size = 10\nmax_retries = 100/,
      'queue = "mpesa-inbox-dlq"\nmax_batch_size = 10\nmax_retries = 100\ndead_letter_queue = "mpesa-inbox-dlq"',
    )
    expect(() => assertQueueConfig(bad, policy)).toThrow(/nested dead_letter_queue/)
  })
})
