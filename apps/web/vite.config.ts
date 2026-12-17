import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const root = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      injectRegister: false,
      registerType: 'prompt',
      manifest: false,
      scope: '/read/',
      workbox: {
        navigateFallback: '/read/index.html',
        navigateFallbackAllowlist: [/^\/read/],
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        // The reader cache must not pull in the portal or staff bundles.
        globIgnores: [
          '**/node_modules/**/*',
          'index.html',
          'admin/**',
          'assets/portal-*.js',
          'assets/admin-*.js',
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  build: {
    rollupOptions: {
      input: {
        portal: resolve(root, 'index.html'),
        admin: resolve(root, 'admin/index.html'),
        read: resolve(root, 'read/index.html'),
      },
    },
  },
})
