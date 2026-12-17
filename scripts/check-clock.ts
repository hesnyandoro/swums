import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertProductionClockGuard } from '../apps/api/src/clock/index'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const toml = readFileSync(resolve(root, 'apps/api/wrangler.toml'), 'utf8')

try {
  assertProductionClockGuard(toml)
  console.log('check:clock: production as-of override unreachable')
} catch (error) {
  console.error(`check:clock: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
