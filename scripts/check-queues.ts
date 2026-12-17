import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertQueueConfig, loadPolicy } from './queue-policy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const toml = readFileSync(resolve(root, 'apps/api/wrangler.toml'), 'utf8')
const policy = loadPolicy(readFileSync(resolve(root, 'apps/api/queue-policy.json'), 'utf8'))

assertQueueConfig(toml, policy)
console.log('check:queues: INV-03 ok')
