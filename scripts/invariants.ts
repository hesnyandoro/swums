import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export const INVARIANT_COUNT = 21

const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage', '.wrangler', '.git'])

export type InvariantStatus = 'implemented' | 'pending'

export type CatalogEntry = {
  status: InvariantStatus
  owner: string
  summary: string
}

const ROW = /^\|\s*(INV-\d{2})\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/

export function invariantId(index: number): string {
  return `INV-${String(index).padStart(2, '0')}`
}

export function parseCatalog(markdown: string): Map<string, CatalogEntry> {
  const catalog = new Map<string, CatalogEntry>()
  for (const line of markdown.split(/\r?\n/)) {
    const match = ROW.exec(line.trim())
    if (!match || match[1] === undefined || match[2] === undefined || match[3] === undefined || match[4] === undefined) {
      continue
    }
    const status = match[2].toLowerCase()
    if (status !== 'implemented' && status !== 'pending') {
      throw new Error(`${match[1]} status must be implemented or pending`)
    }
    if (catalog.has(match[1])) {
      throw new Error(`duplicate catalog row ${match[1]}`)
    }
    catalog.set(match[1], { status, owner: match[3], summary: match[4] })
  }
  return catalog
}

export function collectTaggedFiles(root: string): { path: string; text: string }[] {
  const files: { path: string; text: string }[] = []
  walk(root, root, files)
  return files
}

function walk(root: string, directory: string, files: { path: string; text: string }[]): void {
  for (const name of readdirSync(directory)) {
    if (SKIP_DIRECTORIES.has(name)) continue
    const path = join(directory, name)
    const info = statSync(path)
    if (info.isDirectory()) {
      walk(root, path, files)
      continue
    }
    const rel = relative(root, path).split('\\').join('/')
    if (rel.endsWith('.test.ts') || rel.endsWith('.test.tsx') || rel === 'scripts/check-queues.ts') {
      files.push({ path: rel, text: readFileSync(path, 'utf8') })
    }
  }
}

export function tagsIn(files: { path: string; text: string }[]): Map<string, string[]> {
  const tags = new Map<string, string[]>()
  const pattern = /\bINV-\d{2}\b/g
  for (const file of files) {
    const found = new Set(file.text.match(pattern) ?? [])
    for (const tag of found) {
      const paths = tags.get(tag) ?? []
      paths.push(file.path)
      tags.set(tag, paths)
    }
  }
  return tags
}

export function assertInvariantTraceability(
  catalog: Map<string, CatalogEntry>,
  files: { path: string; text: string }[],
): void {
  for (let index = 1; index <= INVARIANT_COUNT; index += 1) {
    const id = invariantId(index)
    if (!catalog.has(id)) {
      throw new Error(`tests/invariants.md is missing ${id}`)
    }
  }

  for (const id of catalog.keys()) {
    const number = Number(id.slice(4))
    if (number < 1 || number > INVARIANT_COUNT) {
      throw new Error(`${id} is outside INV-01..INV-${invariantId(INVARIANT_COUNT).slice(4)}`)
    }
  }

  const tags = tagsIn(files)
  for (const [id, entry] of catalog) {
    if (entry.status !== 'implemented') continue
    const hits = tags.get(id) ?? []
    if (hits.length === 0) {
      throw new Error(`${id} is implemented but no test is tagged with it`)
    }
  }

  for (const [id, paths] of tags) {
    if (!catalog.has(id)) {
      throw new Error(`${id} is tagged in ${paths.join(', ')} but missing from tests/invariants.md`)
    }
  }
}
