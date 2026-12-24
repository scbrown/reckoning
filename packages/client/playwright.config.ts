import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright E2E Test Configuration
 *
 * Run with: pnpm run test:e2e
 * UI mode: pnpm run test:e2e:ui
 *
 * Tests run against the real backend - only external services
 * (AI generation, ElevenLabs TTS) are mocked.
 */
export default defineConfig({
  testDir: './e2e',
  // These need their own servers: run them with `pnpm run test:e2e:trial`, `test:e2e:new-game` and `test:e2e:five-beats`.
  testIgnore: ['trial.spec.ts', 'new-game.spec.ts', 'five-beats.spec.ts', 'reload.spec.ts', 'both-screens.spec.ts'],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],

  /* Run both client and server before starting the tests */
  webServer: [
    {
      command: 'USE_MOCK_AI=true pnpm --filter @reckoning/server dev',
      url: 'http://localhost:3001/health',
      reuseExistingServer: !process.env.CI,
      timeout: 120000,
      cwd: '../..',
    },
    {
      command: 'pnpm --filter @reckoning/client dev',
      url: 'http://localhost:5173',
      reuseExistingServer: !process.env.CI,
      timeout: 120000,
      cwd: '../..',
    },
  ],
});
