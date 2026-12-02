import { defineConfig } from '@playwright/test';

// E2E runs against `vite preview` (production build, no COOP/COEP headers), so the
// coi-serviceworker path used on GitHub Pages is what gets tested.
// Edge is used because it is installed on Windows and headless Edge uses the real GPU.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 15 * 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173/',
    channel: process.env.PW_CHANNEL ?? 'msedge',
    headless: process.env.HEADED !== '1',
    acceptDownloads: true,
    // Fail fast instead of waiting forever on an element that never becomes actionable.
    actionTimeout: 30_000,
  },
  webServer: {
    command: 'npx vite preview --port 4173 --strictPort',
    url: 'http://localhost:4173/',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
