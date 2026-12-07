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
  // trial.spec.ts needs its own fixture servers: run it with `pnpm run test:e2e:trial`.
  testIgnore: 'trial.spec.ts',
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
