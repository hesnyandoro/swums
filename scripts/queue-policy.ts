export const INBOX_QUEUE = 'mpesa-inbox'
export const DEAD_LETTER_QUEUE = 'mpesa-inbox-dlq'
export const SMS_OUTBOX_QUEUE = 'sms-outbox'
export const SMS_DEAD_LETTER_QUEUE = 'sms-outbox-dlq'
export const PDF_OUTBOX_QUEUE = 'pdf-outbox'
export const PDF_DEAD_LETTER_QUEUE = 'pdf-outbox-dlq'
export const RETENTION_SECONDS = 1_209_600
export const LOCAL_DATABASE_URL = 'postgresql://swums@127.0.0.1:5432/swums'
export const ACCESS_TEAM_PLACEHOLDER = 'placeholder.cloudflareaccess.com'

const PLACEHOLDER_ID = /^0{31}[0-9a-f]$/

const ENV_ORDER = ['local', 'test', 'production'] as const
type EnvName = (typeof ENV_ORDER)[number]

const BLOCKS: Record<
  EnvName,
  {
    worker: string | null
    workerName: string
    hyperdrive: string
    r2: string
    consumer: string
    producer: string
    vars: string
    assets: string
  }
> = {
  local: {
    worker: null,
    workerName: 'swums-api',
    hyperdrive: 'hyperdrive',
    r2: 'r2_buckets',
    consumer: 'queues.consumers',
    producer: 'queues.producers',
    vars: 'vars',
    assets: 'assets',
  },
  test: {
    worker: 'env.test',
    workerName: 'swums-api-test',
    hyperdrive: 'env.test.hyperdrive',
    r2: 'env.test.r2_buckets',
    consumer: 'env.test.queues.consumers',
    producer: 'env.test.queues.producers',
    vars: 'env.test.vars',
    assets: 'env.test.assets',
  },
  production: {
    worker: 'env.production',
    workerName: 'swums-prod',
    hyperdrive: 'env.production.hyperdrive',
    r2: 'env.production.r2_buckets',
    consumer: 'env.production.queues.consumers',
    producer: 'env.production.queues.producers',
    vars: 'env.production.vars',
    assets: 'env.production.assets',
  },
}

const EXPECTED_VARS: Record<EnvName, Record<string, string>> = {
  local: {
    ENVIRONMENT: 'local',
    RESIDENT_SIGNIN_ENABLED: 'false',
    AS_OF_CLOCK_ENABLED: 'true',
    CUSTOMER_AUTH_ADAPTER: 'fake',
    PAYMENTS_MODE: 'mock',
    SMS_MODE: 'mock',
    CF_ACCESS_TEAM_DOMAIN: ACCESS_TEAM_PLACEHOLDER,
    REAL_RESIDENT_DATA: 'false',
  },
  test: {
    ENVIRONMENT: 'test',
    RESIDENT_SIGNIN_ENABLED: 'false',
    AS_OF_CLOCK_ENABLED: 'true',
    CUSTOMER_AUTH_ADAPTER: 'fake',
    PAYMENTS_MODE: 'daraja-sandbox',
    SMS_MODE: 'mock',
    CF_ACCESS_TEAM_DOMAIN: ACCESS_TEAM_PLACEHOLDER,
    REAL_RESIDENT_DATA: 'false',
  },
  production: {
    ENVIRONMENT: 'production',
    RESIDENT_SIGNIN_ENABLED: 'false',
    AS_OF_CLOCK_ENABLED: 'false',
    CUSTOMER_AUTH_ADAPTER: 'supabase',
    PAYMENTS_MODE: 'phase1-stub',
    SMS_MODE: 'mock',
    CF_ACCESS_TEAM_DOMAIN: ACCESS_TEAM_PLACEHOLDER,
    REAL_RESIDENT_DATA: 'false',
  },
}

type EnvironmentQueues = {
  inbox: string
  deadLetterQueue: string
  producerBinding: string
  smsOutbox: string
  smsDeadLetterQueue: string
  smsProducerBinding: string
  pdfOutbox: string
  pdfDeadLetterQueue: string
  pdfProducerBinding: string
  maxRetries: number
  messageRetentionSeconds: number
}

export type QueuePolicy = {
  retentionCommand: string
  allowedQueueNames: string[]
  queues: { name: string; messageRetentionSeconds: number; role: string }[]
  environments: Record<EnvName, EnvironmentQueues>
  inbox: {
    name: string
    producerBinding: string
    maxRetries: number
    deadLetterQueue: string
    messageRetentionSeconds: number
  }
  smsOutbox: {
    name: string
    producerBinding: string
    maxRetries: number
    deadLetterQueue: string
    messageRetentionSeconds: number
  }
  pdfOutbox: {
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
 * INV-03 config guard: max_retries 100, production DLQ mpesa-inbox-dlq, 14-day
 * retention, and production workers_dev / preview_urls off. Also rejects shared
 * Hyperdrive ids, R2 buckets, and queues between test and production, and a
 * production as-of clock.
 */
export function assertQueueConfig(toml: string, policy: QueuePolicy): void {
  assertPolicy(policy)
  assertNoCommittedSecrets(toml)

  const allowed = new Set(policy.allowedQueueNames)
  const { top, blocks } = parseTomlBlocks(toml)
  const production = oneBlock(blocks, 'env.production')
  if (production.values.workers_dev !== 'false') {
    throw new Error('INV-03: production workers_dev must be false')
  }
  if (production.values.preview_urls !== 'false') {
    throw new Error('INV-03: production preview_urls must be false')
  }

  const hyperdriveIds: string[] = []
  const buckets: string[] = []
  const queueNames: string[] = []
  const audiences: string[] = []

  for (const envName of ENV_ORDER) {
    const spec = BLOCKS[envName]
    const queues = policy.environments[envName]
    const workerValues = spec.worker === null ? top : oneBlock(blocks, spec.worker).values
    if (workerValues.name !== spec.workerName) {
      throw new Error(`config: ${envName} Worker name must be ${spec.workerName}`)
    }

    hyperdriveIds.push(...assertHyperdrive(blocks, spec.hyperdrive, envName))
    buckets.push(assertBucket(blocks, spec.r2))
    queueNames.push(
      queues.inbox,
      queues.deadLetterQueue,
      queues.smsOutbox,
      queues.smsDeadLetterQueue,
      queues.pdfOutbox,
      queues.pdfDeadLetterQueue,
    )
    assertConsumer(blocks, spec.consumer, queues)
    assertProducer(blocks, spec.producer, queues)
    audiences.push(assertVars(blocks, spec.vars, envName))
    assertAssets(blocks, spec.assets)
  }

  assertUnique('Hyperdrive ids', hyperdriveIds)
  assertUnique('R2 buckets', buckets)
  assertUnique('queue names', queueNames)
  assertUnique('Access audience placeholders', audiences)
  assertDisjoint('a Hyperdrive id', hyperdriveIdsFor(blocks, 'test'), hyperdriveIdsFor(blocks, 'production'))
  assertDisjoint('an R2 bucket', [assertBucket(blocks, BLOCKS.test.r2)], [assertBucket(blocks, BLOCKS.production.r2)])
  if (
    policy.environments.test.inbox === policy.environments.production.inbox ||
    policy.environments.test.deadLetterQueue === policy.environments.production.deadLetterQueue ||
    policy.environments.test.smsOutbox === policy.environments.production.smsOutbox ||
    policy.environments.test.smsDeadLetterQueue === policy.environments.production.smsDeadLetterQueue ||
    policy.environments.test.pdfOutbox === policy.environments.production.pdfOutbox ||
    policy.environments.test.pdfDeadLetterQueue === policy.environments.production.pdfDeadLetterQueue
  ) {
    throw new Error('config: test and production must not share queues')
  }

  for (const block of blocks) {
    const queue = block.values.queue
    if (queue !== undefined && !allowed.has(queue)) {
      throw new Error(`INV-03: unexpected queue "${queue}" in [[${block.header}]]`)
    }
    const deadLetter = block.values.dead_letter_queue
    if (deadLetter !== undefined && !allowed.has(deadLetter)) {
      throw new Error(`INV-03: unexpected dead letter queue "${deadLetter}"`)
    }
  }
}

function assertPolicy(policy: QueuePolicy): void {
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
  if (policy.environments.production.inbox !== INBOX_QUEUE) {
    throw new Error(`INV-03: production inbox queue must be ${INBOX_QUEUE}`)
  }
  if (policy.environments.production.deadLetterQueue !== DEAD_LETTER_QUEUE) {
    throw new Error(`INV-03: production dead letter queue must be ${DEAD_LETTER_QUEUE}`)
  }
  if (!policy.smsOutbox || policy.smsOutbox.name !== SMS_OUTBOX_QUEUE) {
    throw new Error(`INV-03: sms outbox queue must be ${SMS_OUTBOX_QUEUE}`)
  }
  if (policy.smsOutbox.producerBinding !== 'SMS_OUTBOX') {
    throw new Error('INV-03: SMS producer binding must be SMS_OUTBOX')
  }
  if (policy.smsOutbox.maxRetries !== 100) {
    throw new Error('INV-03: SMS max_retries must be 100')
  }
  if (policy.smsOutbox.deadLetterQueue !== SMS_DEAD_LETTER_QUEUE) {
    throw new Error(`INV-03: SMS dead letter queue must be ${SMS_DEAD_LETTER_QUEUE}`)
  }
  if (policy.smsOutbox.messageRetentionSeconds !== RETENTION_SECONDS) {
    throw new Error(`INV-03: SMS outbox retention must be ${RETENTION_SECONDS} seconds`)
  }
  if (policy.environments.production.smsOutbox !== SMS_OUTBOX_QUEUE) {
    throw new Error(`INV-03: production SMS outbox must be ${SMS_OUTBOX_QUEUE}`)
  }
  if (policy.environments.production.smsDeadLetterQueue !== SMS_DEAD_LETTER_QUEUE) {
    throw new Error(`INV-03: production SMS dead letter must be ${SMS_DEAD_LETTER_QUEUE}`)
  }
  if (!policy.pdfOutbox || policy.pdfOutbox.name !== PDF_OUTBOX_QUEUE) {
    throw new Error(`INV-03: pdf outbox queue must be ${PDF_OUTBOX_QUEUE}`)
  }
  if (policy.pdfOutbox.producerBinding !== 'PDF_OUTBOX') {
    throw new Error('INV-03: PDF producer binding must be PDF_OUTBOX')
  }
  if (policy.pdfOutbox.maxRetries !== 100) {
    throw new Error('INV-03: PDF max_retries must be 100')
  }
  if (policy.pdfOutbox.deadLetterQueue !== PDF_DEAD_LETTER_QUEUE) {
    throw new Error(`INV-03: PDF dead letter queue must be ${PDF_DEAD_LETTER_QUEUE}`)
  }
  if (policy.pdfOutbox.messageRetentionSeconds !== RETENTION_SECONDS) {
    throw new Error(`INV-03: PDF outbox retention must be ${RETENTION_SECONDS} seconds`)
  }
  if (policy.environments.production.pdfOutbox !== PDF_OUTBOX_QUEUE) {
    throw new Error(`INV-03: production PDF outbox must be ${PDF_OUTBOX_QUEUE}`)
  }
  if (policy.environments.production.pdfDeadLetterQueue !== PDF_DEAD_LETTER_QUEUE) {
    throw new Error(`INV-03: production PDF dead letter must be ${PDF_DEAD_LETTER_QUEUE}`)
  }
  if (
    policy.environments.test.inbox === policy.environments.production.inbox ||
    policy.environments.test.deadLetterQueue === policy.environments.production.deadLetterQueue ||
    policy.environments.test.smsOutbox === policy.environments.production.smsOutbox ||
    policy.environments.test.smsDeadLetterQueue === policy.environments.production.smsDeadLetterQueue ||
    policy.environments.test.pdfOutbox === policy.environments.production.pdfOutbox ||
    policy.environments.test.pdfDeadLetterQueue === policy.environments.production.pdfDeadLetterQueue
  ) {
    throw new Error('config: test and production must not share queues')
  }

  const declared = new Set<string>()
  for (const envName of ENV_ORDER) {
    const env = policy.environments[envName]
    if (env.maxRetries !== 100) {
      throw new Error(`INV-03: ${envName} max_retries must be 100`)
    }
    if (env.messageRetentionSeconds !== RETENTION_SECONDS) {
      throw new Error(`INV-03: ${envName} retention must be ${RETENTION_SECONDS} seconds`)
    }
    if (env.producerBinding !== 'MPESA_INBOX') {
      throw new Error(`INV-03: ${envName} producer binding must be MPESA_INBOX`)
    }
    if (env.smsProducerBinding !== 'SMS_OUTBOX') {
      throw new Error(`INV-03: ${envName} SMS producer binding must be SMS_OUTBOX`)
    }
    if (env.pdfProducerBinding !== 'PDF_OUTBOX') {
      throw new Error(`INV-03: ${envName} PDF producer binding must be PDF_OUTBOX`)
    }
    if (env.inbox === env.deadLetterQueue) {
      throw new Error(`INV-03: ${envName} inbox and dead letter queue must differ`)
    }
    if (env.smsOutbox === env.smsDeadLetterQueue) {
      throw new Error(`INV-03: ${envName} SMS outbox and dead letter queue must differ`)
    }
    if (env.pdfOutbox === env.pdfDeadLetterQueue) {
      throw new Error(`INV-03: ${envName} PDF outbox and dead letter queue must differ`)
    }
    declared.add(env.inbox)
    declared.add(env.deadLetterQueue)
    declared.add(env.smsOutbox)
    declared.add(env.smsDeadLetterQueue)
    declared.add(env.pdfOutbox)
    declared.add(env.pdfDeadLetterQueue)
  }

  const allowed = new Set(policy.allowedQueueNames)
  if (allowed.size !== declared.size || [...declared].some((name) => !allowed.has(name))) {
    throw new Error('INV-03: allowedQueueNames must be exactly the environment queue names')
  }
  if (!policy.queues || policy.queues.length !== declared.size) {
    throw new Error('INV-03: queues must list every environment queue once')
  }
  const listed = new Set<string>()
  for (const queue of policy.queues) {
    if (queue.messageRetentionSeconds !== RETENTION_SECONDS) {
      throw new Error(`INV-03: ${queue.name} retention must be ${RETENTION_SECONDS} seconds`)
    }
    if (!declared.has(queue.name)) {
      throw new Error(`INV-03: unexpected queue "${queue.name}" in queue policy`)
    }
    listed.add(queue.name)
  }
  if (listed.size !== declared.size) {
    throw new Error('INV-03: queues must list every environment queue once')
  }
}

function assertHyperdrive(blocks: TomlBlock[], header: string, envName: EnvName): string[] {
  const matches = blocks.filter((block) => block.header === header)
  if (matches.length !== 2) {
    throw new Error(`config: expected two [[${header}]] bindings (HYPERDRIVE and HYPERDRIVE_CACHED)`)
  }
  const byBinding = new Map(matches.map((block) => [block.values.binding, block.values]))
  const ids: string[] = []
  for (const binding of ['HYPERDRIVE', 'HYPERDRIVE_CACHED']) {
    const values = byBinding.get(binding)
    const id = values?.id ?? ''
    if (!PLACEHOLDER_ID.test(id)) {
      throw new Error(`config: [[${header}]] ${binding} id must stay a placeholder`)
    }
    const localUrl = values?.localConnectionString
    if (envName === 'local') {
      if (localUrl !== LOCAL_DATABASE_URL) {
        throw new Error('config: local Hyperdrive must point at the Docker Postgres URL')
      }
    } else if (localUrl !== undefined) {
      throw new Error(`config: ${envName} Hyperdrive must not set localConnectionString`)
    }
    ids.push(id)
  }
  return ids
}

function hyperdriveIdsFor(blocks: TomlBlock[], envName: EnvName): string[] {
  return assertHyperdrive(blocks, BLOCKS[envName].hyperdrive, envName)
}

function assertBucket(blocks: TomlBlock[], header: string): string {
  const matches = blocks.filter((block) => block.header === header)
  if (matches.length !== 1 || matches[0]?.values.binding !== 'OBJECTS') {
    throw new Error(`config: expected one [[${header}]] OBJECTS placeholder`)
  }
  const bucket = matches[0]?.values.bucket_name ?? ''
  if (!bucket.startsWith('swums-objects-') || !bucket.endsWith('-placeholder')) {
    throw new Error(`config: [[${header}]] bucket_name must stay a placeholder`)
  }
  return bucket
}

function assertConsumer(blocks: TomlBlock[], header: string, queues: EnvironmentQueues): void {
  const matches = blocks.filter((block) => block.header === header)
  if (matches.length !== 6) {
    throw new Error(
      `INV-03: expected inbox, inbox DLQ, SMS outbox, SMS DLQ, PDF outbox, and PDF DLQ consumers under [[${header}]]`,
    )
  }
  const byQueue = new Map(matches.map((block) => [block.values.queue, block.values]))

  const inbox = byQueue.get(queues.inbox)
  if (!inbox) {
    throw new Error(`INV-03: missing [[${header}]] for ${queues.inbox}`)
  }
  if (inbox.max_retries !== '100') {
    throw new Error(`INV-03: [[${header}]] ${queues.inbox} max_retries must be 100`)
  }
  if (inbox.dead_letter_queue !== queues.deadLetterQueue) {
    throw new Error(`INV-03: [[${header}]] ${queues.inbox} dead_letter_queue must be ${queues.deadLetterQueue}`)
  }
  if (inbox.max_batch_size !== '10') {
    throw new Error(`INV-03: [[${header}]] ${queues.inbox} max_batch_size must be 10`)
  }

  const dlq = byQueue.get(queues.deadLetterQueue)
  if (!dlq) {
    throw new Error(`INV-03: missing [[${header}]] for ${queues.deadLetterQueue}`)
  }
  if (dlq.max_retries !== '100') {
    throw new Error(`INV-03: [[${header}]] ${queues.deadLetterQueue} max_retries must be 100`)
  }
  if (dlq.max_batch_size !== '10') {
    throw new Error(`INV-03: [[${header}]] ${queues.deadLetterQueue} max_batch_size must be 10`)
  }
  // DLQ consumer writes to R2 and acks; a nested DLQ would invent another queue.
  if (dlq.dead_letter_queue !== undefined) {
    throw new Error(`INV-03: [[${header}]] ${queues.deadLetterQueue} must not declare a nested dead_letter_queue`)
  }

  const sms = byQueue.get(queues.smsOutbox)
  if (!sms) {
    throw new Error(`INV-03: missing [[${header}]] for ${queues.smsOutbox}`)
  }
  if (sms.max_retries !== '100') {
    throw new Error(`INV-03: [[${header}]] ${queues.smsOutbox} max_retries must be 100`)
  }
  if (sms.dead_letter_queue !== queues.smsDeadLetterQueue) {
    throw new Error(
      `INV-03: [[${header}]] ${queues.smsOutbox} dead_letter_queue must be ${queues.smsDeadLetterQueue}`,
    )
  }
  if (sms.max_batch_size !== '10') {
    throw new Error(`INV-03: [[${header}]] ${queues.smsOutbox} max_batch_size must be 10`)
  }

  const smsDlq = byQueue.get(queues.smsDeadLetterQueue)
  if (!smsDlq) {
    throw new Error(`INV-03: missing [[${header}]] for ${queues.smsDeadLetterQueue}`)
  }
  if (smsDlq.max_retries !== '100') {
    throw new Error(`INV-03: [[${header}]] ${queues.smsDeadLetterQueue} max_retries must be 100`)
  }
  if (smsDlq.max_batch_size !== '10') {
    throw new Error(`INV-03: [[${header}]] ${queues.smsDeadLetterQueue} max_batch_size must be 10`)
  }
  if (smsDlq.dead_letter_queue !== undefined) {
    throw new Error(
      `INV-03: [[${header}]] ${queues.smsDeadLetterQueue} must not declare a nested dead_letter_queue`,
    )
  }

  const pdf = byQueue.get(queues.pdfOutbox)
  if (!pdf) {
    throw new Error(`INV-03: missing [[${header}]] for ${queues.pdfOutbox}`)
  }
  if (pdf.max_retries !== '100') {
    throw new Error(`INV-03: [[${header}]] ${queues.pdfOutbox} max_retries must be 100`)
  }
  if (pdf.dead_letter_queue !== queues.pdfDeadLetterQueue) {
    throw new Error(
      `INV-03: [[${header}]] ${queues.pdfOutbox} dead_letter_queue must be ${queues.pdfDeadLetterQueue}`,
    )
  }
  if (pdf.max_batch_size !== '10') {
    throw new Error(`INV-03: [[${header}]] ${queues.pdfOutbox} max_batch_size must be 10`)
  }

  const pdfDlq = byQueue.get(queues.pdfDeadLetterQueue)
  if (!pdfDlq) {
    throw new Error(`INV-03: missing [[${header}]] for ${queues.pdfDeadLetterQueue}`)
  }
  if (pdfDlq.max_retries !== '100') {
    throw new Error(`INV-03: [[${header}]] ${queues.pdfDeadLetterQueue} max_retries must be 100`)
  }
  if (pdfDlq.max_batch_size !== '10') {
    throw new Error(`INV-03: [[${header}]] ${queues.pdfDeadLetterQueue} max_batch_size must be 10`)
  }
  if (pdfDlq.dead_letter_queue !== undefined) {
    throw new Error(
      `INV-03: [[${header}]] ${queues.pdfDeadLetterQueue} must not declare a nested dead_letter_queue`,
    )
  }
}

function assertProducer(blocks: TomlBlock[], header: string, queues: EnvironmentQueues): void {
  const matches = blocks.filter((block) => block.header === header)
  if (matches.length !== 3) {
    throw new Error(`INV-03: expected MPESA_INBOX, SMS_OUTBOX, and PDF_OUTBOX producers under [[${header}]]`)
  }
  const byBinding = new Map(matches.map((block) => [block.values.binding, block.values]))
  const mpesa = byBinding.get('MPESA_INBOX')
  if (!mpesa || mpesa.queue !== queues.inbox) {
    throw new Error(`INV-03: [[${header}]] must produce to ${queues.inbox} as MPESA_INBOX`)
  }
  const sms = byBinding.get('SMS_OUTBOX')
  if (!sms || sms.queue !== queues.smsOutbox) {
    throw new Error(`INV-03: [[${header}]] must produce to ${queues.smsOutbox} as SMS_OUTBOX`)
  }
  const pdf = byBinding.get('PDF_OUTBOX')
  if (!pdf || pdf.queue !== queues.pdfOutbox) {
    throw new Error(`INV-03: [[${header}]] must produce to ${queues.pdfOutbox} as PDF_OUTBOX`)
  }
}

function assertVars(blocks: TomlBlock[], header: string, envName: EnvName): string {
  const values = oneBlock(blocks, header).values
  for (const [key, expected] of Object.entries(EXPECTED_VARS[envName])) {
    if (values[key] !== expected) {
      throw new Error(`config: ${envName} ${key} must be "${expected}"`)
    }
  }
  const aud = values.CF_ACCESS_AUD ?? ''
  if (!PLACEHOLDER_ID.test(aud)) {
    throw new Error(`config: ${envName} CF_ACCESS_AUD must stay a placeholder`)
  }
  return aud
}

function assertAssets(blocks: TomlBlock[], header: string): void {
  const values = oneBlock(blocks, header).values
  if (values.directory !== '../web/dist' || values.binding !== 'ASSETS') {
    throw new Error(`config: [${header}] must serve ../web/dist as ASSETS`)
  }
  if (values.html_handling !== 'auto-trailing-slash' || values.not_found_handling !== 'none') {
    throw new Error(`config: [${header}] must not use a single-page fallback`)
  }
}

function oneBlock(blocks: TomlBlock[], header: string): TomlBlock {
  const matches = blocks.filter((block) => block.header === header)
  if (matches.length !== 1 || !matches[0]) {
    throw new Error(`config: expected one [${header}]`)
  }
  return matches[0]
}

function assertUnique(label: string, values: string[]): void {
  if (new Set(values).size !== values.length) {
    throw new Error(`config: ${label} must be unique across local, test, and production`)
  }
}

function assertDisjoint(label: string, left: string[], right: string[]): void {
  const rightSet = new Set(right)
  for (const value of left) {
    if (rightSet.has(value)) {
      throw new Error(`config: test and production must not share ${label}`)
    }
  }
}

function assertNoCommittedSecrets(toml: string): void {
  if (/account_id\s*=/i.test(toml)) {
    throw new Error('config: wrangler.toml must not contain account_id')
  }
  if (/supabase\.co|neon\.tech|api\.cloudflare\.com/i.test(toml)) {
    throw new Error('config: wrangler.toml must not name a live database or Cloudflare API host')
  }
  const urls = toml.match(/postgres(?:ql)?:\/\/[^\s"]+/gi) ?? []
  for (const url of urls) {
    if (url !== LOCAL_DATABASE_URL) {
      throw new Error('config: the only committed Postgres URL is the local Docker connection')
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
