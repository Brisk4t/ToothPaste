import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
// vitest's defineConfig extends vite's with the `test` field
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'ToothPaste.png', 'icon-192.png', 'icon-512.png', 'ToothPaste.svg', 'ToothPaste.glb', 'ToothPaste_GLB.glb'],
      manifest: {
        name: 'ToothPaste',
        short_name: 'ToothPaste',
        description: 'Wireless clipboard synchronization via Bluetooth Low Energy',
        theme_color: '#000000',
        background_color: '#000000',
        display: 'standalone',
        display_override: ['standalone', 'window-controls-overlay'],
        orientation: 'any',
        scope: '/',
        start_url: '/',
        icons: [
          {
            src: 'ToothPaste.ico',
            sizes: '64x64 32x32 24x24 16x16',
            type: 'image/x-icon',
            purpose: 'any'
          },
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable'
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          }
        ]
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024, // 10 MB limit
        globPatterns: ['**/*.{js,css,html,ico,png,svg,glb,json}'],
        // Full-size originals that the app doesn't show
        globIgnores: ['**/node_modules/**/*', 'ToothPasteV2_Cover.png', 'ToothPaste_Mosaico*.png', 'ToothPaste_FullScreen_VideoInput.png'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/.*$/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'dynamic-cache',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 24 * 60 * 60 // 24 hours
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          }
        ]
      },
      devOptions: {
        enabled: true,
        type: 'module'
      }
    })
  ],
  server: {
    host: '0.0.0.0', // Listen on all network interfaces
    port: 3000, // optional
  },
});
