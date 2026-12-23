import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests/ui',
  workers: 1,
  reporter: 'list',
  timeout: 25000,
  expect: { timeout: 5000 },
  use: {
    channel: process.env.BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'chrome' : undefined),
    headless: true,
    viewport: { width: 1320, height: 850 },
    actionTimeout: 5000,
    screenshot: 'only-on-failure',
  },
})
