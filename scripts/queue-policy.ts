export const INBOX_QUEUE = 'mpesa-inbox'
export const DEAD_LETTER_QUEUE = 'mpesa-inbox-dlq'
export const RETENTION_SECONDS = 1_209_600

const CONSUMER_HEADERS = [
  'queues.consumers',
  'env.test.queues.consumers',
  'env.production.queues.consumers',
] as const

const PRODUCER_HEADERS = [
  'queues.producers',
  'env.test.queues.producers',
  'env.production.queues.producers',
] as const

export type QueuePolicy = {
  retentionCommand: string
  allowedQueueNames: string[]
  inbox: {
    name: string
    producerBinding: string
    maxRetries: number
    deadLetterQueue: string
    messageRetentionSeconds: number
  }
  deadLetter: {
    name: string
    messageRetentionSeconds: number
    consumerWritesTo: string
    consumerWritesToPostgres: boolean
  }
}

type TomlBlock = {
  header: string
  values: Record<string, string>
}

export function loadPolicy(text: string): QueuePolicy {
  return JSON.parse(text) as QueuePolicy
}

export function parseTomlBlocks(source: string): { top: Record<string, string>; blocks: TomlBlock[] } {
  const top: Record<string, string> = {}
  const blocks: TomlBlock[] = []
  let current: Record<string, string> | null = null

  for (const rawLine of source.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim()
    if (!line) continue
    const header = /^\[{1,2}([^[\]]+)\]{1,2}$/.exec(line)
    if (header) {
      const block: TomlBlock = { header: header[1] ?? '', values: {} }
      blocks.push(block)
      current = block.values
      continue
    }
    const kv = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=\s*(.*)$/.exec(line)
    const key = kv?.[1] ?? kv?.[2] ?? kv?.[3]
    const rawValue = kv?.[4]
    if (!kv || key === undefined || rawValue === undefined) {
      throw new Error(`Cannot parse TOML line: ${line}`)
    }
    const target = current ?? top
    target[key] = unquote(rawValue.trim())
  }

  return { top, blocks }
}

/**
 * INV-03 config guard: max_retries 100, DLQ mpesa-inbox-dlq, 14-day retention,
 * and production workers_dev / preview_urls off. Also rejects queue names
 * outside §5.3 (mpesa-inbox and its dead-letter queue).
 */
export function assertQueueConfig(toml: string, policy: QueuePolicy): void {
  if (policy.inbox.name !== INBOX_QUEUE) {
    throw new Error(`INV-03: inbox queue must be ${INBOX_QUEUE}`)
  }
  if (policy.inbox.producerBinding !== 'MPESA_INBOX') {
    throw new Error('INV-03: producer binding must be MPESA_INBOX')
  }
  if (policy.inbox.maxRetries !== 100) {
    throw new Error('INV-03: max_retries must be 100')
  }
  if (policy.inbox.deadLetterQueue !== DEAD_LETTER_QUEUE) {
    throw new Error(`INV-03: dead letter queue must be ${DEAD_LETTER_QUEUE}`)
  }
  if (policy.inbox.messageRetentionSeconds !== RETENTION_SECONDS) {
    throw new Error(`INV-03: inbox retention must be ${RETENTION_SECONDS} seconds`)
  }
  if (policy.deadLetter.name !== DEAD_LETTER_QUEUE) {
    throw new Error(`INV-03: dead letter name must be ${DEAD_LETTER_QUEUE}`)
  }
  if (policy.deadLetter.messageRetentionSeconds !== RETENTION_SECONDS) {
    throw new Error(`INV-03: dead letter retention must be ${RETENTION_SECONDS} seconds`)
  }
  if (policy.deadLetter.consumerWritesTo !== 'r2' || policy.deadLetter.consumerWritesToPostgres !== false) {
    throw new Error('INV-03: the DLQ consumer writes to R2 and never to Postgres')
  }
  if (!policy.retentionCommand.includes(String(RETENTION_SECONDS))) {
    throw new Error(`INV-03: retention command must record ${RETENTION_SECONDS} seconds`)
  }

  const allowed = new Set(policy.allowedQueueNames)
  if (allowed.size !== 2 || !allowed.has(INBOX_QUEUE) || !allowed.has(DEAD_LETTER_QUEUE)) {
    throw new Error(`INV-03: allowed queues are only ${INBOX_QUEUE} and ${DEAD_LETTER_QUEUE}`)
  }

  const { blocks } = parseTomlBlocks(toml)
  const production = blocks.filter((block) => block.header === 'env.production')
  if (production.length !== 1) {
    throw new Error('INV-03: [env.production] must be declared once')
  }
  const prod = production[0]
  if (!prod) {
    throw new Error('INV-03: [env.production] must be declared once')
  }
  if (prod.values.workers_dev !== 'false') {
    throw new Error('INV-03: production workers_dev must be false')
  }
  if (prod.values.preview_urls !== 'false') {
    throw new Error('INV-03: production preview_urls must be false')
  }

  for (const header of CONSUMER_HEADERS) {
    const matches = blocks.filter((block) => block.header === header)
    if (matches.length !== 2) {
      throw new Error(`INV-03: expected inbox and DLQ consumers under [[${header}]]`)
    }
    const byQueue = new Map(matches.map((block) => [block.values.queue, block.values]))

    const inbox = byQueue.get(INBOX_QUEUE)
    if (!inbox) {
      throw new Error(`INV-03: missing [[${header}]] for ${INBOX_QUEUE}`)
    }
    if (inbox.max_retries !== '100') {
      throw new Error(`INV-03: [[${header}]] ${INBOX_QUEUE} max_retries must be 100`)
    }
    if (inbox.dead_letter_queue !== DEAD_LETTER_QUEUE) {
      throw new Error(`INV-03: [[${header}]] ${INBOX_QUEUE} dead_letter_queue must be ${DEAD_LETTER_QUEUE}`)
    }

    const dlq = byQueue.get(DEAD_LETTER_QUEUE)
    if (!dlq) {
      throw new Error(`INV-03: missing [[${header}]] for ${DEAD_LETTER_QUEUE}`)
    }
    if (dlq.max_retries !== '100') {
      throw new Error(`INV-03: [[${header}]] ${DEAD_LETTER_QUEUE} max_retries must be 100`)
    }
    // DLQ consumer writes to R2 and acks; a nested DLQ would invent a third queue.
    if (dlq.dead_letter_queue !== undefined) {
      throw new Error(`INV-03: [[${header}]] ${DEAD_LETTER_QUEUE} must not declare a nested dead_letter_queue`)
    }
  }

  for (const header of PRODUCER_HEADERS) {
    const matches = blocks.filter((block) => block.header === header)
    if (matches.length !== 1) {
      throw new Error(`INV-03: expected one [[${header}]]`)
    }
    const values = matches[0]?.values
    if (!values || values.queue !== INBOX_QUEUE || values.binding !== 'MPESA_INBOX') {
      throw new Error(`INV-03: [[${header}]] must produce to ${INBOX_QUEUE} as MPESA_INBOX`)
    }
  }

  for (const block of blocks) {
    const queue = block.values.queue
    if (queue !== undefined && !allowed.has(queue)) {
      throw new Error(`INV-03: unexpected queue "${queue}" in [[${block.header}]]`)
    }
    const deadLetter = block.values.dead_letter_queue
    if (deadLetter !== undefined && deadLetter !== DEAD_LETTER_QUEUE) {
      throw new Error(`INV-03: unexpected dead letter queue "${deadLetter}"`)
    }
  }

  assertBindingPlaceholders(blocks)
}

function assertBindingPlaceholders(blocks: TomlBlock[]): void {
  const hyperdriveIds = new Map<string, string>()
  for (const header of ['hyperdrive', 'env.test.hyperdrive', 'env.production.hyperdrive']) {
    const matches = blocks.filter((block) => block.header === header)
    if (matches.length !== 1) {
      throw new Error(`config: expected one [[${header}]] placeholder`)
    }
    const id = matches[0]?.values.id
    if (!id) {
      throw new Error(`config: [[${header}]] needs a placeholder id`)
    }
    hyperdriveIds.set(header, id)
  }
  const ids = [...hyperdriveIds.values()]
  if (new Set(ids).size !== ids.length) {
    throw new Error('config: local, test, and production Hyperdrive ids must differ')
  }

  for (const header of ['r2_buckets', 'env.test.r2_buckets', 'env.production.r2_buckets']) {
    const matches = blocks.filter((block) => block.header === header)
    if (matches.length !== 1 || matches[0]?.values.binding !== 'OBJECTS') {
      throw new Error(`config: expected one [[${header}]] OBJECTS placeholder`)
    }
    const bucket = matches[0]?.values.bucket_name ?? ''
    if (!bucket.includes('placeholder')) {
      throw new Error(`config: [[${header}]] bucket_name must stay a placeholder`)
    }
  }
}

function stripComment(line: string): string {
  let quote: '"' | "'" | null = null
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#') return line.slice(0, index)
  }
  return line
}

function unquote(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1)
  }
  return value
}
