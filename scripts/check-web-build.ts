import { gzipSync } from 'node:zlib'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * F1.1 initial JavaScript budgets, gzip level 6, per entry HTML.
 * Each figure is the sum of the script files that entry's HTML loads
 * (the entry chunk plus any shared chunks). A resident on `/` must stay
 * under the portal budget and must not receive the admin or reader entries.
 * Later screens have to be further route chunks; they are not in this initial load.
 */
const JS_BUDGET_GZIP = {
  portal: 120 * 1024,
  admin: 120 * 1024,
  read: 120 * 1024,
} as const

const dist = 'apps/web/dist'
const entries = [
  { name: 'portal' as const, html: 'index.html', forbidden: ['admin', 'read'] },
  { name: 'admin' as const, html: 'admin/index.html', forbidden: ['portal', 'read'] },
  { name: 'read' as const, html: 'read/index.html', forbidden: ['portal', 'admin'] },
]

function fail(message: string): never {
  console.error(`check:web: ${message}`)
  process.exit(1)
}

function scriptPaths(html: string): string[] {
  const paths = new Set<string>()
  for (const match of html.matchAll(/\b(?:src|href)="([^"]+\.js)"/g)) {
    const src = match[1] ?? ''
    if (!src.includes('assets/')) continue
    paths.add(src.replace(/^\//, ''))
  }
  return [...paths]
}

function walk(directory: string, files: string[] = []): string[] {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) walk(path, files)
    else files.push(path)
  }
  return files
}

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`
}

if (!existsSync(join(dist, 'index.html'))) {
  fail('apps/web/dist is missing. Run pnpm --filter @swums/web build first.')
}

const report: { entry: string; files: { file: string; raw: number; gzip: number }[]; gzipTotal: number }[] = []

for (const entry of entries) {
  const htmlPath = join(dist, entry.html)
  if (!existsSync(htmlPath)) fail(`missing ${entry.html}`)
  const html = readFileSync(htmlPath, 'utf8')
  const scripts = scriptPaths(html)
  if (scripts.length === 0) fail(`${entry.html} has no script tags`)

  const entryScripts = scripts.filter((file) => file.includes(`/assets/${entry.name}-`) || file.includes(`assets/${entry.name}-`))
  if (entryScripts.length === 0) fail(`${entry.html} does not load an assets/${entry.name}-*.js entry chunk`)

  for (const other of entry.forbidden) {
    const leaked = scripts.filter((file) => file.includes(`assets/${other}-`))
    if (leaked.length > 0) fail(`${entry.html} loads ${other} code: ${leaked.join(', ')}`)
  }

  const files = scripts.map((file) => {
    const raw = readFileSync(join(dist, file))
    return { file, raw: raw.length, gzip: gzipSync(raw).length }
  })
  const gzipTotal = files.reduce((sum, file) => sum + file.gzip, 0)
  report.push({ entry: entry.name, files, gzipTotal })

  const budget = JS_BUDGET_GZIP[entry.name]
  if (gzipTotal > budget) {
    fail(`${entry.name} initial JS is ${kb(gzipTotal)} gzip, over the ${kb(budget)} budget`)
  }

  const bundled = files.map((file) => readFileSync(join(dist, file.file), 'utf8')).join('\n')
  if (entry.name === 'read') {
    if (!/serviceWorker\.register\(\s*[`"']\/sw\.js[`"']\s*,\s*\{\s*scope:\s*[`"']\/read\/[`"']\s*\}\s*\)/.test(bundled)) {
      fail('reader bundle does not register /sw.js with scope "/read/"')
    }
  } else if (bundled.includes('serviceWorker')) {
    fail(`${entry.name} bundle references serviceWorker`)
  }
  if (bundled.includes('mockServiceWorker')) {
    fail(`${entry.name} production bundle includes the MSW worker`)
  }
}

const serviceWorkerPath = join(dist, 'sw.js')
if (!existsSync(serviceWorkerPath)) fail('dist/sw.js was not generated')
const serviceWorker = readFileSync(serviceWorkerPath, 'utf8')
if (!serviceWorker.includes('read/index.html')) fail('sw.js does not precache read/index.html')
if (serviceWorker.includes('assets/portal-')) fail('sw.js precaches the portal entry')
if (serviceWorker.includes('assets/admin-')) fail('sw.js precaches the admin entry')
if (serviceWorker.includes('admin/index.html')) fail('sw.js precaches admin/index.html')
if (/(["'])\/?index\.html\1/.test(serviceWorker)) fail('sw.js precaches the portal index.html')
if (serviceWorker.includes('mockServiceWorker')) fail('sw.js precaches the MSW worker')

const portalHtml = readFileSync(join(dist, 'index.html'), 'utf8')
const adminHtml = readFileSync(join(dist, 'admin/index.html'), 'utf8')
for (const [name, html] of [
  ['portal', portalHtml],
  ['admin', adminHtml],
] as const) {
  if (html.includes('sw.js') || html.includes('serviceWorker')) {
    fail(`${name} HTML injects a service worker`)
  }
}

const css = walk(dist)
  .filter((file) => file.endsWith('.css'))
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n')
if (!css.toLowerCase().includes('#0b5fa5')) fail('built CSS is missing the primary token #0b5fa5')
if (!css.toLowerCase().includes('#08467d')) fail('built CSS is missing the field-mode primary #08467d')

const distFiles = walk(dist)
if (distFiles.some((file) => file.endsWith('/dev/index.html'))) {
  fail('production dist includes the dev component gallery HTML')
}
const bundledJs = distFiles
  .filter((file) => file.endsWith('.js'))
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n')
if (bundledJs.includes('swums-ui-gallery')) {
  fail('production JS includes the dev component gallery')
}

const workerFiles = walk(dist).filter((file) => /\/(sw|workbox-).*\.js$/.test(file))
console.log('Reader service worker (not loaded by / or /admin):')
for (const file of workerFiles) {
  const raw = readFileSync(file)
  console.log(`  ${file.replace(`${dist}/`, '')}: ${kb(raw.length)} raw, ${kb(gzipSync(raw).length)} gzip`)
}

console.log('check:web: route split ok, service worker scope /read/')
console.log('Initial JS (gzip level 6, sum of files each HTML loads):')
for (const entry of report) {
  const budget = JS_BUDGET_GZIP[entry.entry as keyof typeof JS_BUDGET_GZIP]
  console.log(`  ${entry.entry}: ${kb(entry.gzipTotal)} gzip / budget ${kb(budget)}`)
  for (const file of entry.files) {
    console.log(`    ${file.file}: ${kb(file.raw)} raw, ${kb(file.gzip)} gzip`)
  }
}
