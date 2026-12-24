import { defineConfig, devices } from '@playwright/test';

// The tests start and restart the server themselves, so they share its port and run one by one.
// Set E2E_BROWSER=chrome to use an installed Chrome.
export default defineConfig({
  testDir: './e2e',
  testMatch: ['five-beats.spec.ts', 'reload.spec.ts', 'both-screens.spec.ts'],
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:5189',
    ...devices['Desktop Chrome'],
    viewport: { width: 1360, height: 1000 },
    ...(process.env.E2E_BROWSER ? { channel: process.env.E2E_BROWSER } : {}),
  },
  webServer: {
    command: 'RECKONING_API_PORT=3189 ./node_modules/.bin/vite --host 127.0.0.1 --port 5189 --strictPort',
    url: 'http://127.0.0.1:5189',
  },
});
