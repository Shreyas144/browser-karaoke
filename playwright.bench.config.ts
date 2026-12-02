import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// Long-running hardware benchmark of every model ("npm run bench"). Not part of `npm run e2e`.
export default defineConfig({
  ...base,
  testDir: 'tests/bench',
  timeout: 120 * 60_000,
});
