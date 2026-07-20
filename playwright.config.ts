import { defineConfig } from '@playwright/test'

/** Browser flow against a production build (`npm run build` first). The server and the scratch database are started by e2e/server.ts. */
export default defineConfig({
  testDir: 'e2e',
  timeout: 240_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3910', trace: 'off', screenshot: 'only-on-failure' },
  webServer: {
    command: 'npx tsx e2e/server.ts',
    url: 'http://127.0.0.1:3910/healthz',
    reuseExistingServer: false,
    timeout: 120_000,
    env: { E2E_PORT: '3910' },
  },
})
