import { defineConfig } from 'vite';
import { readFileSync, existsSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '../..');
const PORT_FILE = join(PROJECT_ROOT, '.server-port');

/**
 * Read server port from .server-port file, with fallback.
 * Server writes this file on startup for client discovery.
 */
function getServerPort(): number {
  try {
    if (existsSync(PORT_FILE)) {
      const port = parseInt(readFileSync(PORT_FILE, 'utf-8').trim(), 10);
      if (!isNaN(port)) {
        console.log(`[vite] Using server port from .server-port: ${port}`);
        return port;
      }
    }
  } catch (e) {
    // Ignore read errors
  }
  console.log('[vite] No .server-port file found, using default port 3001');
  return 3001;
}

const serverPort = Number(process.env.RECKONING_API_PORT) || getServerPort();

export default defineConfig({
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api/health': {
        target: `http://localhost:${serverPort}`,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
      '/api': {
        target: `http://localhost:${serverPort}`,
        changeOrigin: true,
        // Don't rewrite - server routes include /api prefix
        // When the server stops, the proxy would keep the event stream open, and the page
        // would never connect again.
        configure: (proxy) => {
          proxy.on('proxyRes', (fromServer, _request, toPage) => {
            fromServer.on('close', () => {
              if (!fromServer.complete) toPage.destroy();
            });
          });
        },
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        'party-view': resolve(__dirname, 'party-view.html'),
        trial: resolve(__dirname, 'trial.html'),
      },
    },
  },
  test: {
    environment: 'jsdom',
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/e2e/**',
    ],
  },
});
