import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const webRoot = 'apps/web'

function read(path: string): string {
  return readFileSync(path, 'utf8')
}

function walk(directory: string, files: string[] = []): string[] {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) walk(path, files)
    else files.push(path)
  }
  return files
}

describe('web entries', () => {
  it('splits portal, staff, and reader, and registers the service worker only for /read', () => {
    expect(read(`${webRoot}/index.html`)).toContain('/src/portal/main.tsx')
    expect(read(`${webRoot}/admin/index.html`)).toContain('/src/admin/main.tsx')
    expect(read(`${webRoot}/read/index.html`)).toContain('/src/read/main.tsx')
    expect(read(`${webRoot}/read/index.html`)).toContain('class="reader"')

    const register = read(`${webRoot}/src/read/register-service-worker.ts`)
    expect(register).toContain("export const READER_SERVICE_WORKER_SCOPE = '/read/'")
    expect(register).toContain("export const READER_SERVICE_WORKER_URL = '/sw.js'")
    expect(register).toContain('serviceWorker')
    expect(register).toContain('READER_SERVICE_WORKER_SCOPE')

    const readMain = read(`${webRoot}/src/read/main.tsx`)
    expect(readMain).toContain('registerReaderServiceWorker')
    expect(read(`${webRoot}/src/portal/main.tsx`)).not.toContain('register-service-worker')
    expect(read(`${webRoot}/src/admin/main.tsx`)).not.toContain('register-service-worker')

    for (const file of walk(`${webRoot}/src`)) {
      if (file.endsWith('register-service-worker.ts')) continue
      if (file.endsWith('mocks/browser.ts')) continue
      expect(read(file), relative(webRoot, file)).not.toContain('serviceWorker')
    }
  })

  it('keeps raw design values in tokens.css and points Tailwind at those variables', () => {
    const tokens = read(`${webRoot}/src/tokens.css`)
    for (const token of [
      '--color-text: #14202b',
      '--color-muted: #4a5866',
      '--color-border: #6b7785',
      '--color-primary: #0b5fa5',
      '--color-primary-field: #08467d',
      '--status-paid-fg: #146c2e',
      '--status-paid-bg: #e6f4ea',
      '--status-overdue-fg: #b3261e',
      '--status-overdue-bg: #fdecea',
      '--status-pending-fg: #7a4300',
      '--status-pending-bg: #fff1cc',
      '--status-failed-fg: #7a1230',
      '--status-failed-bg: #f9e3ea',
      '--status-partial-fg: #0b4f8a',
      '--status-partial-bg: #e3eef9',
      '--type-body-size: 16px',
      '--type-body-reader-size: 18px',
      '--type-reading-digits-min: 28px',
      '--type-reading-digits-size: 32px',
      '--font-variant-numeric: tabular-nums',
      '--space-4: 4px',
      '--radius-4: 4px',
      '--radius-8: 8px',
      '--radius-12: 12px',
      '--tap-target: 48px',
      '--elevation-flat: none',
      '--elevation-dialog: 0 4px 12px rgb(0 0 0 / 0.16)',
    ]) {
      expect(tokens).toContain(token)
    }
    expect(tokens).not.toContain('@font-face')

    const styles = read(`${webRoot}/src/styles.css`)
    expect(styles).not.toMatch(/#[0-9a-fA-F]{3,8}/)
    expect(styles).toContain('var(--color-primary)')
    expect(styles).toContain('var(--status-paid-fg)')
    expect(styles).toContain('var(--type-reading-digits-size)')
    expect(styles).toContain('var(--tap-target)')
    expect(styles).toContain('var(--font-variant-numeric)')
    expect(styles).not.toContain('@font-face')
    expect(styles).toContain('var(--type-label-size)')
    expect(styles).toContain('var(--type-caption-size)')
  })

  it('keeps the component gallery out of the production entries', () => {
    for (const entry of [
      'portal/main.tsx',
      'portal/routes.tsx',
      'admin/main.tsx',
      'admin/routes.tsx',
      'read/main.tsx',
      'read/routes.tsx',
      'shell.tsx',
      'bootstrap.tsx',
    ]) {
      const source = read(`${webRoot}/src/${entry}`)
      expect(source, entry).not.toContain('swums-ui-gallery')
      expect(source, entry).not.toContain('dev/gallery')
    }
    const viteConfig = read(`${webRoot}/vite.config.ts`)
    expect(viteConfig).not.toContain('dev/index.html')
    expect(viteConfig).toContain("portal: resolve(root, 'index.html')")
    expect(read(`${webRoot}/dev/index.html`)).toContain('/src/dev/main.tsx')

    for (const file of [...walk(`${webRoot}/src/ui`), ...walk(`${webRoot}/src/dev`)]) {
      if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue
      expect(read(file), relative(webRoot, file)).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })
})
