import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseFile, setLevel } from '../helpers';

/**
 * The app on a phone: touch emulation, narrow screens (320, 360, 390 px wide). Own file and own browser
 * context, so the one-day library of app.spec.ts is not disturbed by the song this one makes.
 */

const FIX = join(process.cwd(), 'tests', 'fixtures');
const SONG_LRC = existsSync(join(FIX, 'song.lrc')) ? readFileSync(join(FIX, 'song.lrc'), 'utf8') : '';
const WIDTHS = [320, 360, 390];
const HEIGHT = 740;

test.describe.configure({ mode: 'serial' });

let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
  for (const f of ['mix.wav', 'song.lrc']) {
    if (!existsSync(join(FIX, f))) throw new Error(`Missing fixture ${f}: run "npm run fixtures" first`);
  }
  context = await browser.newContext({ viewport: { width: 390, height: HEIGHT }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, acceptDownloads: true });
  await context.route('https://lrclib.net/api/search**', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      body: JSON.stringify([{ id: 2, trackName: 'Fixture', artistName: 'Test', albumName: 'B', duration: 40, instrumental: false, plainLyrics: 'a', syncedLyrics: SONG_LRC }]),
    }),
  );
  page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
});

test.afterAll(async () => {
  await context?.close();
});

/** Fails if anything visible sticks out of the screen, the page scrolls sideways, or the page column leaves its side padding. */
async function expectFits(p: Page, label: string): Promise<void> {
  const bad = await p.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > vw) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('.eq, .table-wrap, .sr')) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > vw + 1 || r.left < -1) out.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className)} ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    const view = document.querySelector<HTMLElement>('main > section:not([hidden])');
    if (view) {
      const r = view.getBoundingClientRect();
      if (r.left < 15.5 || r.right > vw - 15.5) out.push(`page column ${r.left.toFixed(1)}..${r.right.toFixed(1)} leaves its 16 px side padding (screen ${vw})`);
    }
    return out;
  });
  expect(bad, label).toEqual([]);
}

async function atEveryWidth(label: string, then?: (w: number) => Promise<void>): Promise<void> {
  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w, height: HEIGHT });
    await then?.(w);
    await expectFits(page, `${label} at ${w} px`);
  }
  await page.setViewportSize({ width: 390, height: HEIGHT });
}

/** Elements matching `selector` that are shown but too small to hit with a finger. */
async function tooSmall(p: Page, selector: string, minW = 36, minH = 44): Promise<string[]> {
  return p.locator(selector).evaluateAll(
    (els, [w, h]) =>
      els
        .filter((e) => {
          const cs = getComputedStyle(e);
          const r = e.getBoundingClientRect();
          return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
        })
        .map((e) => {
          const r = e.getBoundingClientRect();
          return r.width < w - 0.6 || r.height < h - 0.6 ? `${e.id ? '#' + e.id : e.tagName.toLowerCase()}.${String(e.className)} ${Math.round(r.width)}x${Math.round(r.height)}` : '';
        })
        .filter(Boolean),
    [minW, minH],
  );
}

test('the first page fits phones, and Options is a sheet with a Done button', async () => {
  await page.goto('/');
  await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
  await expect(page.locator('#v-add')).toBeVisible();
  await atEveryWidth('first page');
  // The hint inside the field has to fit: it gets shorter on the narrowest screens.
  await page.setViewportSize({ width: 320, height: HEIGHT });
  await expect(page.locator('#link')).toHaveAttribute('placeholder', 'Song or YouTube link');
  await page.setViewportSize({ width: 390, height: HEIGHT });
  await expect(page.locator('#link')).toHaveAttribute('placeholder', 'Pick a song or paste a link'); // a touch screen: nothing to drop
  expect(await tooSmall(page, '#opt-btn, #browse, #next', 44, 44)).toEqual([]);

  await page.locator('#opt-btn').tap();
  await expect(page.locator('#opts')).toBeVisible();
  await setLevel(page, 'pro');
  await atEveryWidth('Options (Professional)');
  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w, height: HEIGHT });
    const box = (await page.locator('#opts').boundingBox())!;
    expect(box.x, `sheet left at ${w}`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `sheet right at ${w}`).toBeLessThanOrEqual(w);
    expect(box.y + box.height, `sheet bottom at ${w}`).toBeLessThanOrEqual(HEIGHT);
  }
  await page.setViewportSize({ width: 390, height: HEIGHT });
  expect(await tooSmall(page, '#opts select, #opts .seg label, #opts .switch-row, #opts .btn-sm, #opt-done')).toEqual([]);
  // Text in fields is 16 px or bigger: iOS zooms the whole page in on anything smaller.
  expect(await page.locator('#p-model').evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16);
  await page.locator('label:has(input[name=level][value=simple])').tap();
  await page.locator('#opt-done').scrollIntoViewIfNeeded();
  await page.locator('#opt-done').tap();
  await expect(page.locator('#opts')).toBeHidden();
});

test('a song can be made by touch, and the progress and done pages fit', async () => {
  await chooseFile(page, join(FIX, 'mix.wav'), 'mix.wav', '0:40');
  await atEveryWidth('a song chosen');
  expect(await tooSmall(page, '#chip-x', 40, 40)).toEqual([]);
  await page.locator('#next').tap();
  await expect(page.locator('#v-work')).toBeVisible();
  await atEveryWidth('progress');
  await expect(page.locator('#v-done')).toBeVisible({ timeout: 10 * 60_000 });
  await expect(page.locator('#ly-body .ln').first()).toBeVisible({ timeout: 30_000 });
  await atEveryWidth('done page');
  expect(await tooSmall(page, '#play, #seek, .tracks label, #ly-edit-btn, .mini-switch, #lyrics-full, .dl-row .btn, #redo, #restart, #saved-rm, #opt-btn')).toEqual([]);

  // Custom mix: the slider keeps a usable length even on the narrowest screen.
  await page.locator('label:has(input[name=track][value=mix])').tap();
  await expect(page.locator('#mixrow')).toBeVisible();
  await atEveryWidth('custom mix', async (w) => {
    if (w === 320) expect((await page.locator('#mixv').boundingBox())!.width).toBeGreaterThanOrEqual(100);
  });
  await page.locator('label:has(input[name=track][value=karaoke])').tap();

  // Every lyrics tool fits, and its fields are 16 px.
  await page.locator('#ly-edit-btn').tap();
  for (const tab of ['search', 'paste', 'tap', 'write']) {
    await page.locator(`[role=tab][data-tab=${tab}]`).tap();
    await atEveryWidth(`lyrics tool "${tab}"`);
    expect(await tooSmall(page, '.tabs [role=tab], [data-panel]:not([hidden]) .btn-sm, [data-panel]:not([hidden]) select', 36, 44), tab).toEqual([]);
  }
  expect(await page.locator('#stt-lang').evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16);
  await page.locator('#ly-edit-btn').tap();

  // Full-screen lyrics (the phone has no fullscreen API for this, so the page fakes it).
  await page.locator('#lyrics-full').tap();
  await atEveryWidth('full-screen lyrics');
  await page.locator('#lyr-close').tap();
});

test('Options stays on screen when the page is scrolled down, and Compare models fits', async () => {
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.evaluate(() => document.getElementById('opt-btn')!.click()); // the real button has scrolled away
  await expect(page.locator('#opts')).toBeVisible();
  const box = (await page.locator('#opts').boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(HEIGHT);
  await page.locator('#opt-done').scrollIntoViewIfNeeded();
  await page.locator('#opt-done').tap();
  await expect(page.locator('#opts')).toBeHidden();
  await page.evaluate(() => window.scrollTo(0, 0));

  await setLevel(page, 'pro');
  await page.locator('#tool-compare').scrollIntoViewIfNeeded();
  await page.locator('#tool-compare').tap();
  await expect(page.locator('#compare')).toBeVisible();
  await atEveryWidth('Compare models');
  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w, height: HEIGHT });
    const d = (await page.locator('#compare').boundingBox())!;
    expect(d.x + d.width, `dialog right at ${w}`).toBeLessThanOrEqual(w);
    expect(d.y + d.height, `dialog bottom at ${w}`).toBeLessThanOrEqual(HEIGHT);
  }
  await page.setViewportSize({ width: 390, height: HEIGHT });
  // The model list is a list of check boxes, not green circles (the Done page's tick shares a name with it once did).
  const boxes = page.locator('#bench-models label.check');
  expect(await boxes.count()).toBeGreaterThan(0);
  const look = await boxes.first().evaluate((e) => {
    const cs = getComputedStyle(e);
    return { bg: cs.backgroundColor, radius: cs.borderRadius, h: e.getBoundingClientRect().height };
  });
  expect(look.bg).toBe('rgba(0, 0, 0, 0)');
  expect(look.radius).not.toBe('50%');
  expect(look.h).toBeLessThan(60);
  expect(await tooSmall(page, '#compare .btn-sm, #compare .btn, #compare select, #compare input[type=number], #bench-models label.check', 36, 44)).toEqual([]);
  await page.locator('#cmp-close').tap();
  await expect(page.locator('#compare')).toBeHidden();
  await page.keyboard.press('Escape');
});

test('the recent-songs list fits, and a saved song opens by touch', async () => {
  await page.locator('#restart').scrollIntoViewIfNeeded();
  await page.locator('#restart').tap();
  await expect(page.locator('#v-add')).toBeVisible();
  await expect(page.locator('#recent-list li')).toHaveCount(1, { timeout: 60_000 });
  await atEveryWidth('recent songs');
  expect(await tooSmall(page, '#recent-clear, .rc-open, .rc-x')).toEqual([]);
  await page.locator('.rc-open').tap();
  await expect(page.locator('#v-done')).toBeVisible({ timeout: 60_000 });
  await atEveryWidth('a reopened song');
});
