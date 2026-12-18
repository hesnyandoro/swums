import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const root = dirname(fileURLToPath(import.meta.url))

/** Directory indexes are /admin/, /read/, and the dev-only gallery at /dev/. Redirect the slash-less paths so the router basename and the reader service-worker scope match the document URL. */
function redirectDirectoryEntries(): Plugin {
  const redirect: Connect.NextHandleFunction = (req, res, next) => {
    const url = req.url?.split('?')[0]
    if (url === '/admin' || url === '/read' || url === '/dev') {
      res.statusCode = 302
      res.setHeader('Location', `${url}/`)
      res.end()
      return
    }
    next()
  }
  return {
    name: 'redirect-directory-entries',
    configureServer(server) {
      server.middlewares.use(redirect)
    },
    configurePreviewServer(server) {
      server.middlewares.use(redirect)
    },
  }
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    redirectDirectoryEntries(),
    VitePWA({
      injectRegister: false,
      registerType: 'prompt',
      manifest: false,
      // Used if registration is ever injected. The /read entry also passes this scope to register().
      scope: '/read/',
      workbox: {
        navigateFallback: '/read/index.html',
        navigateFallbackAllowlist: [/^\/read(\/|$)/],
        navigateFallbackDenylist: [/^\/$/, /^\/admin(\/|$)/],
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        globIgnores: [
          '**/node_modules/**/*',
          'index.html',
          'admin/**',
          'mockServiceWorker.js',
          'dev/**',
          'assets/portal-*',
          'assets/admin-*',
        ],
        skipWaiting: true,
        clientsClaim: true,
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  build: {
    // Route chunks stay out of the entry. The preload map of those later
    // screens was large enough to push the admin shell over its gzip budget.
    // HTML modulepreload links for the shell itself are unchanged.
    modulePreload: {
      resolveDependencies(_filename, deps, { hostType }) {
        return hostType === 'html' ? deps : []
      },
    },
    rollupOptions: {
      input: {
        portal: resolve(root, 'index.html'),
        admin: resolve(root, 'admin/index.html'),
        read: resolve(root, 'read/index.html'),
      },
      // The component gallery HTML under dev/ is served by `vite` only.
      // It is not a production input, so it cannot land in these bundles.
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/chunk-[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
})
