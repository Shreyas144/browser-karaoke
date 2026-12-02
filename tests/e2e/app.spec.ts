import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const FIX = join(process.cwd(), 'tests', 'fixtures');
const need = ['mix.wav', 'inst.wav', 'vocal.wav', 'song.lrc'];

test.describe.configure({ mode: 'serial' });

let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
  for (const f of need) {
    if (!existsSync(join(FIX, f))) throw new Error(`Missing fixture ${f}: run "npm run fixtures" first`);
  }
  context = await browser.newContext({ acceptDownloads: true });
  page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') console.log(`[browser ${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
});

test.afterAll(async () => {
  await context?.close();
});

/** Compare the app's result against the known fixture stems, inside the page. */
async function measure(p: Page): Promise<{ baseline: number; inst: number; vocal: number; samples: number }> {
  const inst = readFileSync(join(FIX, 'inst.wav')).toString('base64');
  const voc = readFileSync(join(FIX, 'vocal.wav')).toString('base64');
  const mix = readFileSync(join(FIX, 'mix.wav')).toString('base64');
  return p.evaluate(
    async ({ inst, voc, mix }) => {
      const dec = async (b64: string) => {
        const bin = atob(b64);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        const ab = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(u8.buffer);
        return [ab.getChannelData(0), ab.getChannelData(1)];
      };
      const snr = (ref: Float32Array[], est: Float32Array[]) => {
        let s = 0;
        let e = 0;
        for (let c = 0; c < 2; c++) {
          const n = Math.min(ref[c].length, est[c].length);
          for (let i = 0; i < n; i++) {
            s += ref[c][i] ** 2;
            e += (ref[c][i] - est[c][i]) ** 2;
          }
        }
        return 10 * Math.log10(s / e);
      };
      const k = (window as unknown as { __karaoke: { result: { instrumental: Float32Array[]; vocals: Float32Array[] } | null } }).__karaoke;
      const r = k.result;
      if (!r) throw new Error('no result');
      const [ri, rv, rm] = await Promise.all([dec(inst), dec(voc), dec(mix)]);
      return { baseline: snr(ri, rm), inst: snr(ri, r.instrumental), vocal: snr(rv, r.vocals), samples: r.instrumental[0].length };
    },
    { inst, voc, mix },
  );
}

async function pickModel(p: Page, id: string): Promise<void> {
  await p.locator(`input[name=model][value=${id}]`).check();
}

test('loads, becomes cross-origin isolated via the service worker, detects the GPU', async () => {
  await page.goto('/');
  // coi-serviceworker reloads the page once after registering.
  await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
  await expect(page.locator('#env')).not.toHaveText(/Checking/);
  console.log('ENV:', await page.locator('#env').innerText());
  await expect(page.locator('.model')).toHaveCount(6);
  await expect(page.locator('#go')).toBeDisabled();
});

test('rejects a file that is not audio', async () => {
  await page.locator('#file').setInputFiles({ name: 'notes.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not audio at all') });
  await expect(page.locator('#error')).toBeVisible();
  await expect(page.locator('#error-text')).toContainText('could not be decoded');
  await page.locator('#error-close').click();
  await expect(page.locator('#go')).toBeDisabled();
});

test('separates the fixture with SCNet Small and removes most of the voice', async () => {
  await page.locator('#file').setInputFiles(join(FIX, 'mix.wav'));
  await expect(page.locator('#song-info')).toContainText('0:40');
  await pickModel(page, 'scnet_small');
  await expect(page.locator('#go')).toBeEnabled();
  const t0 = Date.now();
  await page.locator('#go').click();
  await expect(page.locator('#progress')).toBeVisible();
  await expect(page.locator('#player')).toBeVisible({ timeout: 10 * 60_000 });
  await expect(page.locator('#progress')).toBeHidden();
  console.log(`SCNet Small end-to-end (incl. download/compile): ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log('RESULT:', await page.locator('#result-info').innerText());
  const m = await measure(page);
  console.log(
    `SNR instrumental: baseline (mix as-is) ${m.baseline.toFixed(2)} dB → model ${m.inst.toFixed(2)} dB ` +
      `(+${(m.inst - m.baseline).toFixed(2)} dB); vocal estimate ${m.vocal.toFixed(2)} dB`,
  );
  expect(m.samples).toBe(40 * 44100);
  expect(m.inst - m.baseline).toBeGreaterThan(3);
  await expect(page.locator('#models .badge.ok').first()).toBeVisible(); // "downloaded" badge appears
});

test('plays, seeks, and synced lyrics follow playback', async () => {
  await page.locator('#lrc-text').fill(readFileSync(join(FIX, 'song.lrc'), 'utf8'));
  await page.locator('#lrc-apply').click();
  await expect(page.locator('.lyric')).toHaveCount(6);
  await page.locator('#play').click();
  await page.waitForTimeout(1200);
  const t1 = await page.evaluate(() => (window as unknown as { __karaoke: { player: { currentTime: number } } }).__karaoke.player.currentTime);
  expect(t1).toBeGreaterThan(0.5);
  await expect(page.locator('#play')).toHaveText('❚❚');
  // Seek to 10 s: the third line starts at ~9.1 s.
  await page.evaluate(() => (window as unknown as { __karaoke: { player: { seek(t: number): Promise<void> } } }).__karaoke.player.seek(10));
  await expect(page.locator('.lyric.current')).toHaveText(/Drums, bass and chords/);
  // Clicking a line seeks there.
  await page.locator('.lyric').nth(4).click();
  await expect(page.locator('.lyric.current')).toHaveText(/Sing along now/);
  // Vocal slider changes the output level live (no throw), then karaoke again.
  await page.locator('#vocal').fill('50');
  await expect(page.locator('#vocal-out')).toHaveText('50%');
  await page.locator('#vocal').fill('0');
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveText('▶');
});

test('downloads the karaoke track as WAV', async () => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#dl-inst').click()]);
  expect(dl.suggestedFilename()).toBe('mix (karaoke).wav');
  const path = await dl.path();
  expect(statSync(path).size).toBe(44 + 40 * 44100 * 4);
});

test('tap-to-sync builds a valid LRC file', async () => {
  await page.locator('.tab[data-tab=tap]').click();
  await page.locator('#tap-text').fill('first line\n\n[Chorus]\nsecond line\nthird line');
  await page.locator('#tap-start').click();
  await expect(page.locator('#tap-status')).toContainText('Line 1 of 3');
  await page.locator('body').click({ position: { x: 2, y: 2 } }); // focus out of the textarea
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(600);
    await page.keyboard.press('Space');
  }
  await expect(page.locator('#tap-status')).toContainText('All 3 lines stamped');
  await expect(page.locator('.lyric')).toHaveCount(3);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#tap-save').click()]);
  expect(dl.suggestedFilename()).toBe('mix.lrc');
  const text = readFileSync(await dl.path(), 'utf8');
  const stamps = [...text.matchAll(/^\[(\d\d):(\d\d\.\d\d)\](.*)$/gm)].map((m) => ({ t: Number(m[1]) * 60 + Number(m[2]), text: m[3] }));
  expect(stamps.map((s) => s.text)).toEqual(['first line', 'second line', 'third line']);
  expect(stamps[1].t).toBeGreaterThan(stamps[0].t);
  expect(stamps[2].t).toBeGreaterThan(stamps[1].t);
  await page.keyboard.press('Space'); // pause
});

test('lyrics search shows LRCLIB results and loads synced lyrics (mocked API)', async () => {
  await context.route('https://lrclib.net/api/search**', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      body: JSON.stringify([
        { id: 1, trackName: 'Plain One', artistName: 'Band', albumName: 'A', duration: 200, instrumental: false, plainLyrics: 'x', syncedLyrics: null },
        { id: 2, trackName: 'Fixture', artistName: 'Test', albumName: 'B', duration: 40, instrumental: false, plainLyrics: 'a', syncedLyrics: '[00:01.00]Mock line one\n[00:03.00]Mock line two' },
      ]),
    }),
  );
  await page.locator('.tab[data-tab=search]').click();
  await expect(page.locator('#lrclib-q')).toHaveValue('mix');
  await page.locator('#lrclib-q').fill('test fixture');
  await page.locator('#lrclib-go').click();
  const hits = page.locator('#lrclib-results .hit');
  await expect(hits).toHaveCount(2);
  await expect(hits.first()).toContainText('Test — Fixture'); // synced ranked first
  await hits.first().click();
  await expect(page.locator('.lyric')).toHaveCount(2);
  await expect(page.locator('.lyric').first()).toHaveText('Mock line one');
  await context.unroute('https://lrclib.net/api/search**');
});

test('cancel stops a run, and the next run still works', async () => {
  await page.locator('#go').click();
  await expect(page.locator('#prog-title')).toContainText('Removing vocals', { timeout: 120_000 });
  await page.locator('#cancel').click();
  await expect(page.locator('#progress')).toBeHidden();
  await expect(page.locator('#go-hint')).toHaveText('Cancelled.');
  await expect(page.locator('#error')).toBeHidden();
  await page.locator('#go').click();
  await expect(page.locator('#progress')).toBeVisible();
  await expect(page.locator('#progress')).toBeHidden({ timeout: 10 * 60_000 });
  await expect(page.locator('#error')).toBeHidden();
  await expect(page.locator('#player')).toBeVisible();
});

test('"Test all models" runs the chosen models on a clip and offers Listen/Use', async () => {
  await page.locator('#bench-open').click();
  await expect(page.locator('#bench')).toBeVisible();
  const boxes = page.locator('#bench-models input[type=checkbox]');
  const n = await boxes.count();
  for (let i = 0; i < n; i++) {
    const b = boxes.nth(i);
    if (await b.isDisabled()) continue;
    const v = await b.getAttribute('value');
    await b.setChecked(v === 'scnet_small');
  }
  await page.locator('#bench-len').selectOption('15');
  await page.locator('#bench-start').fill('5');
  await expect(page.locator('#bench-total')).toContainText('1 model');
  await page.locator('#bench-run').click();
  const row = page.locator('#bench-table tbody tr').first();
  await expect(row).toHaveClass(/done/, { timeout: 10 * 60_000 });
  console.log('BENCH ROW:', (await row.innerText()).replace(/\s+/g, ' '));
  await row.getByRole('button', { name: '▶ Karaoke' }).click();
  await row.getByRole('button', { name: 'Use' }).click();
  await expect(page.locator('input[name=model][value=scnet_small]')).toBeChecked();
  await expect(page.locator('#models .badge.speed').first()).toBeVisible();
  await page.locator('#bench-close').click();
});
