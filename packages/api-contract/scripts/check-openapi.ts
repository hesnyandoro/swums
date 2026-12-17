import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderOpenApiDocument } from '../src/app'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = resolve(packageRoot, 'openapi.json')
const rendered = renderOpenApiDocument()

if (process.argv.includes('--write')) {
  writeFileSync(target, rendered)
  console.log(`wrote ${target}`)
} else {
  const committed = readFileSync(target, 'utf8')
  if (committed !== rendered) {
    console.error('openapi.json is stale. Run: pnpm --filter @swums/api-contract check:openapi -- --write')
    process.exit(1)
  }
  console.log('openapi.json matches the contract')
}
