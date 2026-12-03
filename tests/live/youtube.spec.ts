import { test, expect } from '@playwright/test';

// Needs the internet, yt-dlp and ffmpeg. Nothing is mocked: the page talks to the real helper
// (started by playwright.live.config.ts), which talks to YouTube. Run: npm run e2e:live
const VIDEO = process.env.YT_URL ?? 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

test('a real YouTube link becomes a karaoke track through the real helper', async ({ page }) => {
  page.on('console', (m) => {
    if (m.type() === 'error' && !/VerifyEachNode|Failed to load resource/.test(m.text())) console.log(`[browser error] ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
  await page.goto('/');
  await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });

  await page.locator('#link').fill(VIDEO);
  // The helper's own health check: reachable, and yt-dlp and ffmpeg are installed.
  await expect(page.locator('#hint')).toContainText('helper is running', { timeout: 30_000 });
  await expect(page.locator('#next')).toBeEnabled();
  await page.locator('#next').click();

  await expect(page.locator('#job-mt')).toContainText('youtube.com/watch', { timeout: 60_000 });
  await expect(page.locator('#v-done')).toBeVisible({ timeout: 15 * 60_000 });

  const title = (await page.locator('#done-nm').textContent()) ?? '';
  console.log(`LIVE title: ${title}`);
  expect(title.length).toBeGreaterThan(3);
  expect(title).not.toBe('YouTube video');

  const info = await page.evaluate(() => {
    const k = (window as unknown as { __karaoke: { player: { duration: number; names: string[] } } }).__karaoke;
    return { duration: k.player.duration, names: k.player.names };
  });
  console.log(`LIVE audio: ${info.duration.toFixed(1)} s, tracks ${info.names.join(', ')}`);
  expect(info.duration).toBeGreaterThan(60);
  expect(info.names).toEqual(expect.arrayContaining(['original', 'inst', 'vocals']));

  // The real LRCLIB, searched with the cleaned video title.
  await expect(page.locator('#ly-body .ln').first()).toBeVisible({ timeout: 30_000 });
  console.log(`LIVE lyrics: ${await page.locator('#ly-tag').textContent()}, ${await page.locator('#ly-body .ln').count()} lines`);

  // Real singing against real lyrics: how much of the song does Whisper (the smallest size) get?
  const truth = (await page.locator('#ly-body .ln').allTextContents()).join(' ');
  await page.locator('#ly-edit-btn').click();
  await page.locator('#ly-edit [data-tab=write]').click();
  await page.locator('#stt-lang').selectOption('en');
  await page.locator('#stt-model').selectOption('base');
  await page.locator('#stt-go').click();
  await expect(page.locator('#stt-save')).toBeVisible({ timeout: 15 * 60_000 });
  const written = (await page.locator('#ly-body .ln').allTextContents()).join(' ');
  const words = (t: string) => t.toLowerCase().replace(/[^a-z\s']/g, ' ').split(/\s+/).filter((w) => w.length > 1);
  const heard = new Set(words(written));
  const said = words(truth);
  const hit = said.filter((w) => heard.has(w)).length / Math.max(1, said.length);
  console.log(`LIVE write-out: ${await page.locator('#ly-body .ln').count()} lines, ${(hit * 100).toFixed(0)}% of the real lyrics' words found`);
  console.log(`LIVE write-out sample: ${written.slice(0, 200)}`);
  expect(written.length).toBeGreaterThan(50);

  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-dl=karaoke]').click()]);
  const path = await dl.path();
  const { statSync } = await import('node:fs');
  expect(statSync(path).size).toBeGreaterThan(5_000_000);
  console.log(`LIVE karaoke file: ${dl.suggestedFilename()}, ${(statSync(path).size / 1e6).toFixed(1)} MB`);
});
