import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/browser',
  use: {
    baseURL: process.env.SSR_TEST_URL || 'http://127.0.0.1:3333',
    // Block Service Workers by default so mocked page.route() tests remain deterministic;
    // dedicated Service Worker tests opt into `serviceWorkers: 'allow'`.
    serviceWorkers: 'block',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {},
  },
})
