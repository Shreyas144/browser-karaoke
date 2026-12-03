import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { chooseFile, closeOptions, listZip, openCompare, setLevel, silentWav } from '../helpers';

const FIX = join(process.cwd(), 'tests', 'fixtures');
const need = ['mix.wav', 'inst.wav', 'vocal.wav', 'song.lrc'];
const WAV_BYTES = 44 + 40 * 44100 * 4; // the 40 s stereo fixture as 16-bit WAV
const SONG_LRC = existsSync(join(FIX, 'song.lrc')) ? readFileSync(join(FIX, 'song.lrc'), 'utf8') : '';

test.describe.configure({ mode: 'serial' });

let context: BrowserContext;
let page: Page;

/** What the mocked services answer. Tests change these. */
const mock = {
  helper: 'down' as 'down' | 'up',
  lrclibQueries: [] as string[],
  /** LRCLIB knows no song: the lookup answers with an empty list. */
  lrclibEmpty: false,
};

test.beforeAll(async ({ browser }) => {
  for (const f of need) {
    if (!existsSync(join(FIX, f))) throw new Error(`Missing fixture ${f}: run "npm run fixtures" first`);
  }
  context = await browser.newContext({ acceptDownloads: true });
  // LRCLIB: a decoy with the wrong length first, then the right one.
  await context.route('https://lrclib.net/api/search**', (route) => {
    mock.lrclibQueries.push(new URL(route.request().url()).searchParams.get('q') ?? '');
    if (mock.lrclibEmpty) return route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: '[]' });
    return route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      body: JSON.stringify([
        { id: 1, trackName: 'Wrong Length', artistName: 'Band', albumName: 'A', duration: 200, instrumental: false, plainLyrics: 'x', syncedLyrics: '[00:01.00]Not this one' },
        { id: 2, trackName: 'Fixture', artistName: 'Test', albumName: 'B', duration: 40, instrumental: false, plainLyrics: 'a', syncedLyrics: SONG_LRC },
      ]),
    });
  });
  // The local YouTube helper (the real one needs yt-dlp and the internet).
  await context.route('http://127.0.0.1:8787/**', (route) => {
    if (mock.helper === 'down') return route.abort('connectionrefused');
    const cors = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' };
    const path = new URL(route.request().url()).pathname;
    if (path === '/health') return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: '{"ok":true,"ytdlp":"test"}' });
    if (path === '/info') {
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Test Artist - Fixture (Official Video)', duration: 40, uploader: 'x' }),
      });
    }
    if (path === '/audio') return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'audio/wav' }, body: readFileSync(join(FIX, 'mix.wav')) });
    return route.fulfill({ status: 404, headers: cors, body: '{"error":"nope"}' });
  });
  await context.route('https://i.ytimg.com/**', (route) => route.abort());
  page = await context.newPage();
  page.on('console', (m) => {
    if ((m.type() === 'error' || m.type() === 'warning') && !/VerifyEachNode|Rerunning with verbose|powerPreference|ERR_CONNECTION_REFUSED|Failed to load resource/.test(m.text())) {
      console.log(`[browser ${m.type()}] ${m.text()}`);
    }
  });
  page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
});

test.afterAll(async () => {
  await context?.close();
});

const done = () => expect(page.locator('#v-done')).toBeVisible({ timeout: 10 * 60_000 });
const gains = () => page.evaluate(() => (window as unknown as { __karaoke: { player: { gains(): Record<string, number> } } }).__karaoke.player.gains());
const track = (v: string) => page.locator(`label:has(input[name=track][value=${v}])`);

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

test('loads, becomes cross-origin isolated via the service worker, and shows one field', async () => {
  await page.goto('/');
  // coi-serviceworker reloads the page once after registering.
  await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
  await expect(page.locator('#v-add')).toBeVisible();
  await expect(page.locator('#next')).toBeDisabled();
  await expect(page.locator('#steps')).not.toHaveClass(/on/);
  await page.locator('#opt-btn').click();
  await expect(page.locator('#simple-models label.model')).toHaveCount(3);
  await expect(page.locator('input[name=smodel][value=scnet_small]')).toBeChecked(); // smallest model is the default
  await expect(page.locator('#pro-set')).toBeHidden();
  await expect(page.locator('#engine-note')).not.toHaveText(/Checking/);
  console.log('ENGINE:', await page.locator('#engine-note').innerText());
  await closeOptions(page);
});

test('rejects what is not audio, video or a YouTube link', async () => {
  await page.locator('#file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  await expect(page.locator('#hint')).toContainText('not an audio or video file');
  await expect(page.locator('#next')).toBeDisabled();
  await page.locator('#link').fill('hello');
  await expect(page.locator('#next')).toBeDisabled();
  await page.locator('#link').fill('https://example.com/song.mp3');
  await expect(page.locator('#hint')).toContainText('Only YouTube');
  await expect(page.locator('#next')).toBeDisabled();
  await page.locator('#link').fill('');
  // An .mp3 name with junk inside is accepted at first and refused once it is read.
  await page.locator('#file').setInputFiles({ name: 'broken.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not audio at all') });
  await expect(page.locator('#next')).toBeEnabled();
  await page.locator('#next').click();
  await expect(page.locator('#v-add')).toBeVisible();
  await expect(page.locator('#hint')).toContainText('could not be decoded');
  await page.locator('#chip-x').click();
  await expect(page.locator('#link')).toBeVisible();
  await expect(page.locator('#next')).toBeDisabled();
});

test('a song over 10 minutes is refused before any work', async () => {
  await page.locator('#file').setInputFiles({ name: 'long.wav', mimeType: 'audio/wav', buffer: silentWav(11 * 60) });
  await expect(page.locator('#chip-mt')).toContainText('11:00');
  await expect(page.locator('#hint')).toContainText('10 minutes');
  await expect(page.locator('#next')).toBeDisabled();
  await page.locator('#chip-x').click();
});

test('separates the fixture with the default model and removes most of the voice', async () => {
  await chooseFile(page, join(FIX, 'mix.wav'), 'mix.wav', '0:40');
  await expect(page.locator('#next')).toBeEnabled();
  const t0 = Date.now();
  await page.locator('#next').click();
  await expect(page.locator('#v-work')).toBeVisible();
  await expect(page.locator('#steps')).toHaveClass(/on/);
  await expect(page.locator('#stages li')).toHaveCount(4);
  await done();
  console.log(`SCNet Small end-to-end (incl. download/compile): ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log('MADE:', await page.locator('#made').innerText());
  await expect(page.locator('#made')).toContainText('SCNet Small');
  const m = await measure(page);
  console.log(
    `SNR instrumental: baseline (mix as-is) ${m.baseline.toFixed(2)} dB → model ${m.inst.toFixed(2)} dB ` +
      `(+${(m.inst - m.baseline).toFixed(2)} dB); vocal estimate ${m.vocal.toFixed(2)} dB`,
  );
  expect(m.samples).toBe(40 * 44100);
  expect(m.inst - m.baseline).toBeGreaterThan(3);
  await expect(page.locator('#row-voc')).toBeVisible();
  await expect(page.locator('#row-stems')).toBeHidden();
  await expect(page.locator('#inst-row')).toBeHidden();
  await expect(page.locator('#t-dur')).toHaveText('0:40');
  expect(await page.evaluate(() => (window as unknown as { __karaoke: { player: { names: string[] } } }).__karaoke.player.names)).toEqual(['original', 'inst', 'vocals']);
  expect(await gains()).toEqual({ original: 0, inst: 1, vocals: 0 });
});

test('lyrics are found by themselves, follow playback, and follow every track', async () => {
  // The decoy (wrong length) is ignored; the right one is picked from the file name's search.
  await expect(page.locator('#ly-body .ln')).toHaveCount(6);
  await expect(page.locator('#ly-tag')).toContainText('Synced');
  expect(mock.lrclibQueries[0]).toBe('mix');
  await page.locator('#play').click();
  await expect(page.locator('#play')).toHaveAttribute('aria-label', 'Pause');
  await page.waitForTimeout(1500);
  const t1 = await page.evaluate(() => (window as unknown as { __karaoke: { player: { currentTime: number } } }).__karaoke.player.currentTime);
  expect(t1).toBeGreaterThan(0.5);
  await expect(page.locator('#ly-body .ln.cur')).toHaveCount(1);

  const seek = (t: number) => page.evaluate((x) => (window as unknown as { __karaoke: { player: { seek(t: number): Promise<void> } } }).__karaoke.player.seek(x), t);
  await seek(10); // the third line starts at ~9.1 s
  await expect(page.locator('#ly-body .ln.cur')).toHaveText(/Drums, bass and chords/);
  // The same lyric line is current whichever track is playing.
  await track('vocals').click();
  expect(await gains()).toEqual({ original: 0, inst: 0, vocals: 1 });
  await expect(page.locator('#p-now')).toHaveText('Vocals only');
  await expect(page.locator('#ly-body .ln.cur')).toHaveText(/Drums, bass and chords/);
  await track('original').click();
  expect(await gains()).toEqual({ original: 1, inst: 0, vocals: 0 });
  await expect(page.locator('#ly-body .ln.cur')).toHaveText(/Drums, bass and chords/);
  // Clicking a line seeks there.
  await page.locator('#ly-body .ln').nth(4).click();
  await expect(page.locator('#ly-body .ln.cur')).toHaveText(/Sing along now/);
  // Custom mix: vocals at 50 %.
  await track('mix').click();
  await expect(page.locator('#mixrow')).toBeVisible();
  await page.locator('#mixv').fill('50');
  await expect(page.locator('#mixo')).toHaveText('50%');
  expect(await gains()).toEqual({ original: 0, inst: 1, vocals: 0.5 });
  await track('karaoke').click();
  expect(await gains()).toEqual({ original: 0, inst: 1, vocals: 0 });
  await expect(page.locator('#mixrow')).toBeHidden();
  // Space pauses.
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-label', 'Play');

  // The switch turns lyrics off and back on without asking the network again.
  const calls = mock.lrclibQueries.length;
  await page.locator('label.mini-switch').click();
  await expect(page.locator('#ly-tag')).toHaveText('Off');
  await expect(page.locator('#ly-body .ln')).toHaveCount(0);
  await page.locator('label.mini-switch').click();
  await expect(page.locator('#ly-body .ln')).toHaveCount(6);
  expect(mock.lrclibQueries.length).toBe(calls);
});

test('downloads the karaoke track, the vocals and a custom mix as WAV', async () => {
  const get = async (click: () => Promise<void>) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), click()]);
    return { name: dl.suggestedFilename(), size: statSync(await dl.path()).size };
  };
  expect(await get(() => page.locator('[data-dl=karaoke]').click())).toEqual({ name: 'mix (karaoke).wav', size: WAV_BYTES });
  expect(await get(() => page.locator('[data-dl=vocals]').click())).toEqual({ name: 'mix (vocals).wav', size: WAV_BYTES });
  await track('mix').click();
  await page.locator('#mixv').fill('30');
  expect(await get(() => page.locator('#save-mix').click())).toEqual({ name: 'mix (vocals 30%).wav', size: WAV_BYTES });
  await track('karaoke').click();
});

test('lyrics can be searched by hand, pasted, and tapped in', async () => {
  await page.locator('#ly-edit-btn').click();
  await expect(page.locator('#ly-edit')).toBeVisible();
  // Search
  await expect(page.locator('#lrclib-q')).toHaveValue('Test Fixture'); // filled from the song that was found
  await page.locator('#lrclib-q').fill('test fixture');
  await page.locator('#lrclib-go').click();
  const hits = page.locator('#lrclib-results .hit');
  await expect(hits).toHaveCount(2);
  await expect(hits.first()).toContainText('Test — Fixture'); // the one with the right length is ranked first
  await hits.first().click();
  await expect(page.locator('#ly-body .ln')).toHaveCount(6);
  // Paste plain lyrics: shown without timing
  await page.locator('[role=tab][data-tab=paste]').click();
  await page.locator('#lrc-text').fill('plain one\nplain two\n[Chorus]\nplain three');
  await page.locator('#lrc-apply').click();
  await expect(page.locator('#ly-body .ln.plain')).toHaveCount(3);
  await expect(page.locator('#ly-tag')).toContainText('Your lyrics');
  // Tap to sync
  await page.locator('[role=tab][data-tab=tap]').click();
  await page.locator('#tap-text').fill('first line\n\n[Chorus]\nsecond line\nthird line');
  await page.locator('#tap-start').click();
  await expect(page.locator('#tap-status')).toContainText('Line 1 of 3');
  await page.locator('body').click({ position: { x: 2, y: 2 } }); // focus out of the textarea
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(600);
    await page.keyboard.press('Space');
  }
  await expect(page.locator('#tap-status')).toContainText('All 3 lines stamped');
  await expect(page.locator('#ly-body .ln')).toHaveCount(3);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#tap-save').click()]);
  expect(dl.suggestedFilename()).toBe('mix.lrc');
  const text = readFileSync(await dl.path(), 'utf8');
  const stamps = [...text.matchAll(/^\[(\d\d):(\d\d\.\d\d)\](.*)$/gm)].map((m) => ({ t: Number(m[1]) * 60 + Number(m[2]), text: m[3] }));
  expect(stamps.map((s) => s.text)).toEqual(['first line', 'second line', 'third line']);
  expect(stamps[1].t).toBeGreaterThan(stamps[0].t);
  expect(stamps[2].t).toBeGreaterThan(stamps[1].t);
  await page.keyboard.press('Space'); // pause
  await page.locator('#ly-edit-btn').click();
});

test('Professional: guide vocal, each instrument as a zip, and instrument solos', async () => {
  await setLevel(page, 'pro');
  await expect(page.locator('#pro-set')).toBeVisible();
  await expect(page.locator('#simple-set')).toBeHidden();
  await page.locator('#p-vlevel').fill('20');
  await expect(page.locator('#p-vlevel-o')).toHaveText('20%');
  await page.locator('#p-stems').check();
  await closeOptions(page);
  await page.locator('#redo').click();
  await expect(page.locator('#v-work')).toBeVisible();
  await done();
  await expect(page.locator('#inst-row')).toBeVisible();
  expect(await page.locator('#inst-chips label').allInnerTexts()).toEqual(['Drums', 'Bass', 'Other']);
  await expect(page.locator('#row-stems')).toBeVisible();
  await expect(page.locator('#lbl-karaoke')).toHaveText('Karaoke · vocals at 20%');
  const g = await gains();
  expect(g.inst).toBe(1);
  expect(g.vocals).toBeCloseTo(0.2, 5);
  await track('drums').click();
  expect(await gains()).toMatchObject({ original: 0, inst: 0, vocals: 0, drums: 1, bass: 0, other: 0 });
  await expect(page.locator('#p-now')).toHaveText('Drums only');
  // The zip holds one WAV per instrument.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-dl=instruments]').click()]);
  expect(dl.suggestedFilename()).toBe('mix (instruments).zip');
  const entries = listZip(readFileSync(await dl.path()));
  expect(entries).toEqual([
    { name: 'mix (drums).wav', size: WAV_BYTES },
    { name: 'mix (bass).wav', size: WAV_BYTES },
    { name: 'mix (other).wav', size: WAV_BYTES },
  ]);
  // The karaoke file keeps 20 % of the vocals, so it differs from the 0 % file but has the same length.
  const [kd] = await Promise.all([page.waitForEvent('download'), page.locator('[data-dl=karaoke]').click()]);
  expect(statSync(await kd.path()).size).toBe(WAV_BYTES);
  // Back to Simple: the instrument row goes away and playback falls back to the karaoke track.
  await setLevel(page, 'simple');
  await expect(page.locator('#inst-row')).toBeHidden();
  await expect(page.locator('input[name=track]:checked')).toHaveValue('karaoke');
  await expect(page.locator('#custom-note')).toBeVisible();
  await page.locator('#reset').click();
  await expect(page.locator('#custom-note')).toBeHidden();
  await expect(page.locator('#lbl-karaoke')).toHaveText('Karaoke · vocals at 20%'); // this result keeps the settings it was made with
  await closeOptions(page);
});

test('Compare models runs a clip through chosen models and offers Listen and Use', async () => {
  await openCompare(page);
  const boxes = page.locator('#bench-models input[type=checkbox]');
  const n = await boxes.count();
  expect(n).toBe(6);
  for (let i = 0; i < n; i++) {
    const b = boxes.nth(i);
    if (await b.isDisabled()) continue;
    await b.setChecked((await b.getAttribute('value')) === 'scnet_small');
  }
  await page.locator('#bench-len').selectOption('15');
  await page.locator('#bench-start').fill('5');
  await expect(page.locator('#bench-total')).toContainText('1 model');
  await page.locator('#bench-run').click();
  await expect(page.locator('#bench-stop')).toBeVisible();
  const row = page.locator('#bench-table tbody tr').first();
  await expect(row).toHaveClass(/done/, { timeout: 10 * 60_000 });
  await expect(page.locator('#bench-stop')).toBeHidden();
  console.log('COMPARE ROW:', (await row.innerText()).replace(/\s+/g, ' '));
  await row.getByRole('button', { name: '▶ Karaoke' }).click();
  await row.getByRole('button', { name: 'Use' }).click();
  await expect(page.locator('#compare')).toBeHidden();
  await expect(page.locator('#p-model')).toHaveValue('scnet_small');
  await closeOptions(page);
});

test('start over, cancel a run, and the next run still works', async () => {
  await page.locator('#restart').click();
  await expect(page.locator('#v-add')).toBeVisible();
  await expect(page.locator('#link')).toHaveValue('');
  await expect(page.locator('#next')).toBeDisabled();
  await chooseFile(page, join(FIX, 'mix.wav'), 'mix.wav', '0:40');
  await page.locator('#next').click();
  await expect(page.locator('#stages li').nth(2)).toHaveClass(/active/, { timeout: 120_000 });
  await page.locator('#cancel').click();
  await expect(page.locator('#v-add')).toBeVisible();
  await expect(page.locator('#hint')).toContainText('Cancelled');
  await expect(page.locator('#chip')).toBeVisible(); // the file is still chosen
  await expect(page.locator('#next')).toBeEnabled();
  await page.locator('#next').click();
  await done();
  await expect(page.locator('#ly-body .ln')).toHaveCount(6);
});

const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);

test('no lyrics found: writes them out from the vocals, with times', async () => {
  test.setTimeout(20 * 60_000);
  mock.lrclibEmpty = true;
  await page.locator('#restart').click();
  await chooseFile(page, join(FIX, 'mix.wav'), 'mix.wav', '0:40');
  await page.locator('#next').click();
  await done();
  // Nothing found online, so the page offers to write them out.
  await expect(page.locator('#ly-tag')).toHaveText('Not found');
  await expect(page.locator('#ly-cta')).toBeVisible();
  await page.locator('#ly-write').click();
  await expect(page.locator('#ly-edit')).toBeVisible();
  await expect(page.locator('[data-panel=write]')).toBeVisible();
  // The language and quality lists are filled in, with the download size of each quality.
  await expect(page.locator('#stt-lang option[value=ml]')).toHaveText('Malayalam');
  await expect(page.locator('#stt-model option[value=base]')).toContainText('MB');
  await page.locator('#stt-lang').selectOption('en');
  await page.locator('#stt-model').selectOption('base'); // the smallest one keeps this test short
  await page.locator('#stt-go').click();
  await expect(page.locator('#stt-stop')).toBeVisible();
  await expect(page.locator('#stt-save')).toBeVisible({ timeout: 15 * 60_000 });
  await expect(page.locator('#stt-status')).toContainText('Done');
  await expect(page.locator('#ly-tag')).toContainText('Written out');
  await expect(page.locator('#ly-cta')).toBeHidden();

  // What was written is close to what the voice says, and it is timed.
  const lrc = await page.locator('#lrc-text').inputValue();
  const stamped = [...lrc.matchAll(/^\[(\d+):(\d+\.\d+)\](.+)$/gm)].map((m) => ({ t: Number(m[1]) * 60 + Number(m[2]), text: m[3] }));
  console.log(`WRITTEN OUT: ${stamped.map((l) => `[${l.t.toFixed(2)}] ${l.text}`).join(' | ')}`);
  expect(stamped.length).toBeGreaterThanOrEqual(5);
  expect(stamped.every((l, i) => i === 0 || l.t > stamped[i - 1].t)).toBe(true);
  expect(stamped[stamped.length - 1].t).toBeLessThan(40);
  const heard = new Set(words(stamped.map((l) => l.text).join(' ')));
  const said = words(SONG_LRC.replace(/\[[^\]]*\]/g, ' '));
  const hit = said.filter((w) => heard.has(w)).length / said.length;
  console.log(`WORDS HEARD: ${(hit * 100).toFixed(0)}%`);
  expect(hit).toBeGreaterThan(0.7);

  // It is shown like any other lyrics, and the .lrc can be saved.
  await expect(page.locator('#ly-body .ln')).toHaveCount(stamped.length);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#stt-save').click()]);
  expect(dl.suggestedFilename()).toBe('mix.lrc');
  mock.lrclibEmpty = false;
});

test('YouTube: explains the helper when it is missing, and works through it', async () => {
  await page.locator('#restart').click();
  mock.helper = 'down';
  await page.locator('#link').fill('https://youtu.be/dQw4w9WgXcQ?si=abc');
  await expect(page.locator('#next')).toBeEnabled();
  await expect(page.locator('#hint')).toContainText('helper is not running');
  await page.locator('#next').click();
  await expect(page.locator('#v-add')).toBeVisible();
  await expect(page.locator('#hint')).toContainText('npm run yt-helper');

  mock.helper = 'up';
  mock.lrclibQueries.length = 0;
  await page.locator('#link').fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  await expect(page.locator('#hint')).toContainText('helper is running');
  await page.locator('#next').click();
  await expect(page.locator('#job-mt')).toContainText('youtube.com/watch?v=dQw4w9WgXcQ');
  await done();
  await expect(page.locator('#done-nm')).toHaveText('Test Artist - Fixture (Official Video)');
  await expect(page.locator('#ly-body .ln')).toHaveCount(6);
  expect(mock.lrclibQueries).toEqual(['Test Artist Fixture']); // the video title, cleaned
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-dl=karaoke]').click()]);
  expect(dl.suggestedFilename()).toBe('Test Artist - Fixture (Official Video) (karaoke).wav');
});

interface Saved {
  id: string;
  name: string;
  kind: string;
  createdAt: number;
  expiresAt: number;
  bytes: number;
  tracks: string[];
  lyrics: { text: string; tag: string } | null;
}
type Library = {
  list(): Promise<Saved[]>;
  age(id: string, ms: number): Promise<void>;
  refresh(): Promise<void>;
  currentId(): string | null;
};
const lib = {
  list: () => page.evaluate(() => (window as unknown as { __karaoke: { library: Library } }).__karaoke.library.list()),
  age: (id: string, ms: number) => page.evaluate(([i, m]) => (window as unknown as { __karaoke: { library: Library } }).__karaoke.library.age(i as string, m as number), [id, ms] as const),
  refresh: () => page.evaluate(() => (window as unknown as { __karaoke: { library: Library } }).__karaoke.library.refresh()),
};

test('finished songs are kept for a day: listed, reopened with lyrics, removed by hand and by time', async () => {
  test.setTimeout(10 * 60_000);
  // The YouTube run just finished and was saved in the background.
  await expect(page.locator('#saved-tx')).toContainText('Saved in this browser');
  const est = await page.evaluate(async () => (await navigator.storage.estimate()).quota);
  const songs = await lib.list();
  console.log(`LIBRARY: ${songs.length} songs, ${songs.map((s) => `${s.name} (${(s.bytes / 1e6).toFixed(1)} MB, ${s.tracks.length} tracks)`).join('; ')}; quota ${((est ?? 0) / 1e6).toFixed(0)} MB`);
  expect(songs.map((s) => s.name)).toEqual(['Test Artist - Fixture (Official Video)', 'mix.wav', 'mix.wav', 'mix.wav']);
  expect(songs[0].kind).toBe('youtube');
  for (const s of songs) expect(s.expiresAt - s.createdAt).toBe(24 * 3_600_000);
  // The lyrics that were written out later were stored too; so were the instruments of the Professional run.
  expect(songs[1].lyrics?.tag).toContain('Written out');
  expect(songs[0].lyrics?.tag).toContain('Synced');
  // The oldest song's lyrics were edited by hand (tapped in) after it was saved, and the last edit is what was stored.
  expect(songs[3].lyrics?.tag).toContain('tapped');
  expect(songs[3].tracks).toEqual(['original', 'inst', 'vocals', 'drums', 'bass', 'other']);

  // It is still there after a reload, listed on the first page.
  await page.reload();
  await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
  const rows = page.locator('#recent-list li');
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText('Test Artist - Fixture (Official Video)');
  await expect(rows.first()).toContainText(/\d+ h left/);

  // Open the oldest one (Professional, with instruments): no new separation, no new lyrics lookup.
  const lookups = mock.lrclibQueries.length;
  await rows.last().locator('.rc-open').click();
  await expect(page.locator('#v-done')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#done-nm')).toHaveText('mix');
  await expect(page.locator('#t-dur')).toHaveText('0:40');
  await expect(page.locator('#lbl-karaoke')).toHaveText('Karaoke · vocals at 20%');
  await expect(page.locator('#sz-stems')).toContainText('Drums, Bass, Other');
  await expect(page.locator('#made')).toContainText('SCNet Small');
  await expect(page.locator('#ly-body .ln')).toHaveCount(3); // the three tapped lines, not a fresh lookup
  await expect(page.locator('#ly-tag')).toContainText('tapped');
  await expect(page.locator('#saved-tx')).toContainText('Saved in this browser');
  expect(mock.lrclibQueries.length).toBe(lookups);
  expect(await page.evaluate(() => (window as unknown as { __karaoke: { player: { names: string[] } } }).__karaoke.player.names)).toEqual(['original', 'inst', 'vocals', 'drums', 'bass', 'other']);
  const m = await measure(page);
  console.log(`REOPENED: instrumental ${m.inst.toFixed(2)} dB vs ${m.baseline.toFixed(2)} dB for the mix as-is`);
  expect(m.samples).toBe(40 * 44100);
  expect(m.inst - m.baseline).toBeGreaterThan(3);
  await page.locator('#play').click();
  await expect(page.locator('#play')).toHaveAttribute('aria-label', 'Pause');
  await page.locator('#play').click();

  // Redo works on a reopened song and replaces its saved copy instead of adding another.
  await page.locator('#redo').click();
  await done();
  await expect(page.locator('#saved-tx')).toContainText('Saved in this browser', { timeout: 60_000 });
  expect(await lib.list()).toHaveLength(4);

  // Remove now.
  await page.locator('#saved-rm').click();
  await expect(page.locator('#saved-tx')).toHaveText('Removed from this browser.');
  expect(await lib.list()).toHaveLength(3);
  await page.locator('#restart').click();
  await expect(rows).toHaveCount(3);

  // Time: a song whose day has run out is deleted by itself.
  const [first] = await lib.list();
  await lib.age(first.id, 25 * 3_600_000);
  await lib.refresh();
  await expect(rows).toHaveCount(2);
  expect((await lib.list()).map((s) => s.id)).not.toContain(first.id);

  // Delete one, then all.
  page.once('dialog', (d) => void d.accept());
  await rows.first().locator('.rc-x').click();
  await expect(rows).toHaveCount(1);
  page.once('dialog', (d) => void d.accept());
  await page.locator('#recent-clear').click();
  await expect(page.locator('#recent')).toBeHidden();
  expect(await lib.list()).toHaveLength(0);
});

test('options are remembered after a reload', async () => {
  await page.reload();
  await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
  await expect(page.locator('#opt-lv')).toBeVisible(); // "Pro" badge: Professional was chosen earlier and is remembered
  await setLevel(page, 'simple');
  await closeOptions(page);
  await page.reload();
  await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
  await expect(page.locator('#opt-lv')).toBeHidden();
  await page.locator('#opt-btn').click();
  await expect(page.locator('input[name=smodel][value=scnet_small]')).toBeChecked();
});
