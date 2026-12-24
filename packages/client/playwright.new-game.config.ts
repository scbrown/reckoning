import { defineConfig, devices } from '@playwright/test';

// The real server and client with the mock storyteller and an empty, in-memory game.
export default defineConfig({
  testDir: './e2e',
  testMatch: 'new-game.spec.ts',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:5188', ...devices['Desktop Chrome'],
    ...(process.env.E2E_BROWSER ? { channel: process.env.E2E_BROWSER } : {}) },
  webServer: [
    { command: 'USE_MOCK_AI=true ELEVENLABS_API_KEY= DATABASE_PATH=:memory: PORT=3188 HOST=127.0.0.1 ../../node_modules/.bin/tsx ../server/src/index.ts',
      url: 'http://127.0.0.1:3188/health' },
    { command: 'RECKONING_API_PORT=3188 ./node_modules/.bin/vite --host 127.0.0.1 --port 5188 --strictPort',
      url: 'http://127.0.0.1:5188' },
  ],
});
