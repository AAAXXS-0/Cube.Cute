import { defineConfig } from '@playwright/test'

const port = 5187

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  expect: { timeout: 10000 },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: process.env.STUDY_MARKDOWN_BROWSER_CHANNEL || undefined,
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npm run dev -- --port ${port} --mode test`,
    url: `http://127.0.0.1:${port}`,
    timeout: 60000,
  },
})
