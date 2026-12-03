import { defineConfig } from '@playwright/test';

// Live checks that talk to the real internet: the real YouTube helper (needs yt-dlp, ffmpeg and
// a connection) and the real LRCLIB. Not part of `npm run e2e`; run with `npm run e2e:live`.
export default defineConfig({
  testDir: 'tests/live',
  timeout: 20 * 60_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173/',
    channel: process.env.PW_CHANNEL ?? 'msedge',
    headless: process.env.HEADED !== '1',
    acceptDownloads: true,
    actionTimeout: 30_000,
  },
  webServer: [
    {
      command: 'npx vite preview --port 4173 --strictPort',
      url: 'http://localhost:4173/',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // The helper is what a person would start with start-youtube-helper.cmd.
      command: 'node scripts/yt-helper.mjs',
      url: 'http://127.0.0.1:8787/health',
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
