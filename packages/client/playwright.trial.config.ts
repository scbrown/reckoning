import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'trial.spec.ts',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:5187', ...devices['Desktop Chrome'],
    ...(process.env.E2E_BROWSER ? { channel: process.env.E2E_BROWSER } : {}) },
  webServer: [
    { command: 'DATABASE_PATH=:memory: PIXELSRC_DATA_DIR=./test-results/trial-data ../../node_modules/.bin/tsx ../server/e2e/trial-server.ts',
      url: 'http://127.0.0.1:3187/fixture' },
    { command: 'RECKONING_API_PORT=3187 ./node_modules/.bin/vite --host 127.0.0.1 --port 5187 --strictPort',
      url: 'http://127.0.0.1:5187' },
  ],
});
