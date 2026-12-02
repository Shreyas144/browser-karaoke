/**
 * Audition run on REAL songs: every model (fresh browser context each, so the download is real) separates a
 * clip of each song in data/*.mp3 through the app's own "Test all models" mode. There is no ground truth for
 * real music, so nothing is scored: the point is to save listen/<song>/<model>_karaoke.wav + _vocals.wav
 * (+ original_clip.wav) for listening, and to record timings in docs/bench/<date>-<backend>-songs/<model>.json.
 * The songs and the WAVs stay local (data/ and listen/*.wav are gitignored).
 * Env: BENCH_BACKEND=auto|webgpu|wasm, BENCH_MODELS=a,b (empty = all), BENCH_LEN=15|30|60,
 * BENCH_START=seconds (default 60), BENCH_TIMEOUT_MIN=120 (per model, covers every song), BENCH_SONGS_DIR=data.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const backend = process.env.BENCH_BACKEND ?? 'auto';
const ALL = ['htdemucs', 'scnet_small', 'htdemucs_6s', 'melband_roformer_kim', 'bs_roformer_sw', 'scnet_xl_wide_v5'];
const picked = (process.env.BENCH_MODELS ?? '').split(',').filter(Boolean);
const models = picked.length > 0 ? picked : ALL;
const len = process.env.BENCH_LEN ?? '30';
const start = Number(process.env.BENCH_START ?? '60');
const timeoutMin = Number(process.env.BENCH_TIMEOUT_MIN ?? '120');
const songsDir = join(process.cwd(), process.env.BENCH_SONGS_DIR ?? 'data');
const listenDir = join(process.cwd(), 'listen');
const outDir = join(process.cwd(), 'docs', 'bench', `${new Date().toISOString().slice(0, 10)}-${backend}-songs`);

const songs = readdirSync(songsDir)
  .filter((f) => /\.(mp3|m4a|flac|wav|ogg)$/i.test(f))
  .sort()
  .map((f) => ({
    file: join(songsDir, f),
    name: basename(f),
    // "King of Kotha - Kalapakkaara 8K ..." -> "king-of-kotha"
    slug: f
      .replace(/\.[^.]+$/, '')
      .split(/\s+-\s+|\s+/)
      .slice(0, 3)
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, ''),
  }));

function powerOnline(): string {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance -Namespace root/WMI -ClassName BatteryStatus).PowerOnline'])
      .toString()
      .trim();
  } catch {
    return 'unknown';
  }
}

test('songs found', () => {
  console.log(`songs: ${songs.map((s) => `${s.slug} (${s.name})`).join(' | ')}`);
  expect(songs.length).toBeGreaterThan(0);
});

for (const model of models) {
  test(`audition ${model}`, async ({ browser }) => {
    test.setTimeout(timeoutMin * 60_000);
    const context = await browser.newContext();
    const page = await context.newPage();
    let last = 'not started';
    const t0 = Date.now();
    const lines: string[] = [];
    page.on('console', (m) => {
      const text = m.text();
      if (text.startsWith('[bench]')) {
        last = text;
        lines.push(text);
        console.log(`  ${text}`);
      } else if (m.type() === 'error' && !/VerifyEachNode|Rerunning with verbose/.test(text)) {
        lines.push(`[error] ${text}`);
        console.log(`  [browser error] ${text}`);
      }
    });
    page.on('crash', () => console.log('  [page crashed]'));
    const beat = setInterval(() => console.log(`  [${Math.round((Date.now() - t0) / 1000)} s] last: ${last}`), 60_000);
    const report: Record<string, unknown> = { date: new Date().toISOString(), model, backendRequested: backend, clip: { startSec: start, lengthSec: Number(len) }, songs: {} };
    const failures: string[] = [];
    try {
      await page.goto('/');
      await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
      await expect(page.locator('#env')).not.toHaveText(/Checking/);
      report.env = await page.locator('#env').innerText();
      await page.locator('details.advanced summary').click(); // #backend lives inside the collapsed <details>
      await page.locator('#backend').selectOption(backend);

      for (const song of songs) {
        const tSong = Date.now();
        try {
          const powerBefore = powerOnline();
          await page.locator('#file').setInputFiles(song.file);
          await page.waitForFunction(
            (n) => {
              const s = (window as unknown as { __karaoke: { state: { file?: { name: string }; song: unknown } } }).__karaoke.state;
              return s.file?.name === n && s.song !== null;
            },
            song.name,
            { timeout: 120_000 },
          );
          if (await page.locator('#bench').isHidden()) await page.locator('#bench-open').click();
          const boxes = page.locator('#bench-models input[type=checkbox]');
          for (let i = 0; i < (await boxes.count()); i++) {
            const b = boxes.nth(i);
            if (await b.isDisabled()) continue;
            await b.setChecked((await b.getAttribute('value')) === model);
          }
          await page.locator('#bench-len').selectOption(len);
          await page.locator('#bench-start').fill(String(start));
          await expect(page.locator('#bench-total')).toContainText('1 model');
          await page.locator('#bench-run').click();
          await expect(page.locator('#progress')).toBeVisible();
          await expect(page.locator('#progress')).toBeHidden({ timeout: timeoutMin * 60_000 - 120_000 });

          const out = await page.evaluate(
            ({ start }) => {
              type Row = Record<string, unknown> & { instrumental?: Float32Array[]; vocals?: Float32Array[] };
              const k = (
                window as unknown as {
                  __karaoke: {
                    state: { benchRows: Row[]; song: AudioBuffer };
                    encodeWav16: (ch: Float32Array[], rate: number) => ArrayBuffer;
                  };
                }
              ).__karaoke;
              const r = k.state.benchRows[0];
              const b64 = (buf: ArrayBuffer) => {
                const u8 = new Uint8Array(buf);
                let s = '';
                for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
                return btoa(s);
              };
              const info: Record<string, unknown> = { ...r };
              delete info.instrumental;
              delete info.vocals;
              delete info.live;
              const audio: { karaoke?: string; vocals?: string; original?: string } = {};
              if (r.instrumental && r.vocals) {
                const n = r.instrumental[0].length;
                const off = Math.floor(start * k.state.song.sampleRate);
                const song = k.state.song;
                const orig = [0, 1].map((c) => song.getChannelData(Math.min(c, song.numberOfChannels - 1)).slice(off, off + n));
                audio.karaoke = b64(k.encodeWav16(r.instrumental, 44100));
                audio.vocals = b64(k.encodeWav16(r.vocals, 44100));
                audio.original = b64(k.encodeWav16(orig, 44100));
              }
              return { info, audio };
            },
            { start },
          );
          const info = out.info as Record<string, unknown>;
          if (info.state !== 'done' || !out.audio.karaoke || !out.audio.vocals) throw new Error(`state=${String(info.state)} ${String(info.error ?? '')}`);
          const dir = join(listenDir, song.slug);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, `${model}_karaoke.wav`), Buffer.from(out.audio.karaoke, 'base64'));
          writeFileSync(join(dir, `${model}_vocals.wav`), Buffer.from(out.audio.vocals, 'base64'));
          if (out.audio.original) writeFileSync(join(dir, 'original_clip.wav'), Buffer.from(out.audio.original, 'base64'));
          (report.songs as Record<string, unknown>)[song.slug] = {
            file: song.name,
            wallSec: Math.round((Date.now() - tSong) / 1000),
            mainsPower: { before: powerBefore, after: powerOnline() },
            row: info,
          };
          const f = (x: unknown, d = 1) => (typeof x === 'number' ? x.toFixed(d) : '—');
          console.log(
            `RESULT ${model} ${song.slug} ${info.precision} done on=${info.backendUsed ?? '—'} dl=${f((info.downloadMs as number) / 1000)}s ` +
              `compile=${f((info.compileMs as number) / 1000)}s sep=${f((info.separateMs as number) / 1000)}s rtf=${f(info.rtf, 2)} ` +
              `mains=${powerBefore}/${powerOnline()} -> listen/${song.slug}/${model}_*.wav`,
          );
        } catch (err) {
          failures.push(`${song.slug}: ${String(err)}`);
          (report.songs as Record<string, unknown>)[song.slug] = { file: song.name, failed: String(err), lastPhase: last };
          console.log(`RESULT ${model} ${song.slug} FAILED after ${Math.round((Date.now() - tSong) / 1000)} s; last phase: ${last}`);
          // A failed or aborted run invalidates the engine; reload the page so the next song starts clean.
          await page.reload().catch(() => {});
          await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 }).catch(() => {});
          await page.locator('details.advanced summary').click().catch(() => {});
          await page.locator('#backend').selectOption(backend).catch(() => {});
        }
      }
    } finally {
      clearInterval(beat);
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, `${model}.json`), JSON.stringify({ ...report, totalWallSec: Math.round((Date.now() - t0) / 1000), failures, log: lines }, null, 2));
      await context.close().catch(() => {});
    }
    expect(failures).toEqual([]);
  });
}
