import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['sirwise-logo.png', 'pi-app-validation.txt'],
        manifest: {
          id: '/',
          name: 'SIRWISE Global Digital Hub',
          short_name: 'SIRWISE',
          description: 'Global Digital Knowledge Hub powered by AI Professor.',
          theme_color: '#000000',
          background_color: '#000000',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/sirwise-logo.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/sirwise-logo.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,ico,png,svg,woff,woff2}'],
          navigateFallback: null,
          cleanupOutdatedCaches: true,
          runtimeCaching: [
            {
              urlPattern: ({ url, request }) =>
                request.mode === 'navigate' &&
                !url.pathname.startsWith('/api/') &&
                !url.pathname.startsWith('/downloads/') &&
                !url.pathname.endsWith('.txt') &&
                !url.pathname.endsWith('.xml'),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'html-navigation-cache',
                networkTimeoutSeconds: 3,
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60,
                },
              },
            },
            {
              urlPattern: /^https:\/\/api\.js\/?.*/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'api-cache',
                expiration: {
                  maxEntries: 50,
                  maxAgeSeconds: 60 * 60 * 24, // 1 day
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
    ],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
    define: {
      'process.env.NEXT_PUBLIC_PI_SANDBOX': JSON.stringify(
        process.env.NEXT_PUBLIC_PI_SANDBOX ?? process.env.VITE_PI_SANDBOX ?? process.env.PI_SANDBOX ?? 'true'
      ),
      'process.env.VITE_PI_SANDBOX': JSON.stringify(
        process.env.VITE_PI_SANDBOX ?? process.env.NEXT_PUBLIC_PI_SANDBOX ?? process.env.PI_SANDBOX ?? 'true'
      ),
      'process.env.PI_TESTNET_ENABLED': JSON.stringify(
        process.env.PI_TESTNET_ENABLED ??
          process.env.NEXT_PUBLIC_PI_SANDBOX ??
          process.env.VITE_PI_SANDBOX ??
          process.env.PI_SANDBOX ??
          'true'
      ),
      'process.env.NEXT_PUBLIC_API_BASE_URL': JSON.stringify(
        process.env.NEXT_PUBLIC_API_BASE_URL ?? process.env.VITE_API_BASE_URL ?? ''
      ),
      'process.env.VITE_API_BASE_URL': JSON.stringify(
        process.env.VITE_API_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? ''
      ),
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
