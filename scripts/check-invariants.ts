import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertInvariantTraceability, collectTaggedFiles, parseCatalog } from './invariants'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const catalog = parseCatalog(readFileSync(resolve(root, 'tests/invariants.md'), 'utf8'))
assertInvariantTraceability(catalog, collectTaggedFiles(root))
console.log('check:invariants: INV-01..INV-21 catalog ok')
