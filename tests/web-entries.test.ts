import { execSync } from 'node:child_process'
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
    expect(register).toContain("serviceWorker.register('/sw.js', { scope: '/read/' })")

    for (const file of walk(`${webRoot}/src`)) {
      if (file.endsWith('register-service-worker.ts')) continue
      expect(read(file), relative(webRoot, file)).not.toContain('serviceWorker')
    }
  })

  it('keeps raw design values in tokens.css', () => {
    const tokens = read(`${webRoot}/src/tokens.css`)
    for (const token of [
      '--text: #14202b',
      '--muted: #4a5866',
      '--border: #6b7785',
      '--primary: #0b5fa5',
      '--field-mode-primary: #08467d',
      '--status-paid: #146c2e',
      '--status-overdue: #b3261e',
      '--font-size-base: 16px',
      '--font-size-reader: 18px',
      '--tap-target: 48px',
    ]) {
      expect(tokens).toContain(token)
    }

    const styles = read(`${webRoot}/src/styles.css`)
    expect(styles).not.toMatch(/#[0-9a-fA-F]{3,8}/)
    expect(styles).toContain('var(--primary)')
  })

  it('builds the three pages and keeps the service worker out of portal and staff bundles', () => {
    execSync('pnpm exec vite build', {
      cwd: webRoot,
      stdio: 'pipe',
      env: { ...process.env, NODE_ENV: 'production' },
    })
    const dist = `${webRoot}/dist`
    const portal = read(`${dist}/index.html`)
    const admin = read(`${dist}/admin/index.html`)
    const reader = read(`${dist}/read/index.html`)
    expect(portal).toContain('SWUMS')
    expect(admin).toContain('SWUMS staff')
    expect(reader).toContain('SWUMS reader')
    const serviceWorker = read(`${dist}/sw.js`)
    expect(serviceWorker).toContain('read/index.html')
    expect(serviceWorker).not.toContain('assets/portal-')
    expect(serviceWorker).not.toContain('assets/admin-')
    expect(serviceWorker).not.toContain('admin/index.html')
    expect(serviceWorker).not.toContain('url:"index.html"')

    const css = walk(dist)
      .filter((file) => file.endsWith('.css'))
      .map((file) => read(file))
      .join('\n')
    expect(css.toLowerCase()).toContain('#0b5fa5')

    for (const html of [portal, admin]) {
      for (const script of scriptSources(html)) {
        expect(read(join(dist, script))).not.toContain('serviceWorker')
      }
    }

    const readerScripts = scriptSources(reader).map((script) => read(join(dist, script)))
    expect(readerScripts.some((source) => source.includes('serviceWorker.register'))).toBe(true)
  })
})

function scriptSources(html: string): string[] {
  return [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)]
    .map((match) => match[1] ?? '')
    .filter((src) => src.startsWith('/') || src.startsWith('assets/'))
    .map((src) => src.replace(/^\//, ''))
}
