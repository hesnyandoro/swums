import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertDeployWorkflows } from './deploy-config'
import { assertQueueConfig, loadPolicy } from './queue-policy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const toml = readFileSync(resolve(root, 'apps/api/wrangler.toml'), 'utf8')
const policy = loadPolicy(readFileSync(resolve(root, 'apps/api/queue-policy.json'), 'utf8'))

assertQueueConfig(toml, policy)
assertDeployWorkflows({
  test: readFileSync(resolve(root, '.github/workflows/deploy-test.yml'), 'utf8'),
  production: readFileSync(resolve(root, '.github/workflows/deploy-production.yml'), 'utf8'),
  ci: readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8'),
})
console.log('check:queues: INV-03 ok (environments and deploy workflows)')
