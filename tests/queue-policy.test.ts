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
    expect(() =>
      assertQueueConfig(replaceInSection(toml, 'env.production', 'workers_dev', 'true'), policy),
    ).toThrow(/workers_dev/)
    expect(() =>
      assertQueueConfig(replaceInSection(toml, 'env.production', 'preview_urls', 'true'), policy),
    ).toThrow(/preview_urls/)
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

  it('rejects a Hyperdrive id shared by test and production', () => {
    const bad = toml.replace(
      'id = "00000000000000000000000000000003"',
      'id = "00000000000000000000000000000005"',
    )
    expect(() => assertQueueConfig(bad, policy)).toThrow(/Hyperdrive/)
  })

  it('rejects an R2 bucket shared by test and production', () => {
    const bad = toml.replace('swums-objects-test-placeholder', 'swums-objects-prod-placeholder')
    expect(() => assertQueueConfig(bad, policy)).toThrow(/R2 bucket|placeholder/)
  })

  it('rejects queues shared by test and production', () => {
    const bad = {
      ...policy,
      environments: {
        ...policy.environments,
        test: {
          ...policy.environments.test,
          inbox: policy.environments.production.inbox,
          deadLetterQueue: policy.environments.production.deadLetterQueue,
        },
      },
    }
    expect(() => assertQueueConfig(toml, bad)).toThrow(/must not share queues/)
  })

  it('rejects max_retries other than 100 on the test consumer', () => {
    const bad = replaceInSection(toml, 'env.test.queues.consumers', 'max_retries', '3')
    expect(() => assertQueueConfig(bad, policy)).toThrow(/max_retries/)
  })

  it('rejects a production as-of clock', () => {
    const bad = replaceInSection(toml, 'env.production.vars', 'AS_OF_CLOCK_ENABLED', '"true"')
    expect(() => assertQueueConfig(bad, policy)).toThrow(/AS_OF_CLOCK_ENABLED/)
  })

  it('rejects resident data or resident sign-in in production', () => {
    expect(() =>
      assertQueueConfig(replaceInSection(toml, 'env.production.vars', 'REAL_RESIDENT_DATA', '"true"'), policy),
    ).toThrow(/REAL_RESIDENT_DATA/)
    expect(() =>
      assertQueueConfig(replaceInSection(toml, 'env.production.vars', 'RESIDENT_SIGNIN_ENABLED', '"true"'), policy),
    ).toThrow(/RESIDENT_SIGNIN_ENABLED/)
  })

  it('rejects a committed account id or a non-local database URL', () => {
    expect(() => assertQueueConfig(`${toml}\naccount_id = "0123456789abcdef0123456789abcdef"\n`, policy)).toThrow(
      /account_id/,
    )
    expect(() =>
      assertQueueConfig(`${toml}\n# postgresql://migrator:secret@db.example.supabase.co:5432/postgres\n`, policy),
    ).toThrow(/live database|Postgres URL/)
  })
})

function replaceInSection(source: string, header: string, key: string, rawValue: string): string {
  const lines = source.split('\n')
  let inSection = false
  let replaced = false
  const next = lines.map((line) => {
    const trimmed = line.trim()
    const headerMatch = /^\[{1,2}([^[\]]+)\]{1,2}$/.exec(trimmed)
    if (headerMatch) {
      inSection = headerMatch[1] === header
      return line
    }
    if (!inSection || trimmed.startsWith('#')) return line
    const match = /^(\s*)([A-Za-z0-9_-]+)(\s*=\s*).*$/.exec(line)
    if (!match || match[2] !== key) return line
    replaced = true
    return `${match[1]}${match[2]}${match[3]}${rawValue}`
  })
  if (!replaced) throw new Error(`test did not find ${key} in [${header}]`)
  return next.join('\n')
}
