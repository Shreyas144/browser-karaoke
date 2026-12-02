/**
 * Phase 0 benchmark: one test per model, each in a fresh browser context, using
 * the app's own "Test all models" mode on a clip of the fixture. Each result is
 * scored against the known instrumental and written to
 * docs/bench/<date>-<backend>/<model>.json (a stuck model times out without
 * blocking the rest). Env: BENCH_BACKEND=auto|webgpu|wasm, BENCH_MODELS=a,b,
 * BENCH_LEN=15|30|60, BENCH_START=seconds, BENCH_TIMEOUT_MIN=30.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FIX = join(process.cwd(), 'tests', 'fixtures');
const backend = process.env.BENCH_BACKEND ?? 'auto';
const ALL = ['scnet_small', 'htdemucs_6s', 'htdemucs', 'scnet_xl_wide_v5', 'bs_roformer_sw', 'melband_roformer_kim'];
const picked = (process.env.BENCH_MODELS ?? '').split(',').filter(Boolean);
const models = picked.length > 0 ? picked : ALL;
const len = process.env.BENCH_LEN ?? '30';
const start = Number(process.env.BENCH_START ?? '5');
const timeoutMin = Number(process.env.BENCH_TIMEOUT_MIN ?? '30');
// BENCH_SAVE_AUDIO=1 also writes <model>_karaoke.wav + <model>_vocals.wav (and the original clip) to listen/fixture/
// (gitignored) so every model's two outputs can be auditioned by ear. Its JSON goes to a separate
// "-audio" folder so the recorded Phase 0 numbers are never overwritten.
const saveAudio = process.env.BENCH_SAVE_AUDIO === '1';
const outDir = join(process.cwd(), 'docs', 'bench', `${new Date().toISOString().slice(0, 10)}-${backend}${saveAudio ? '-audio' : ''}`);
const listenDir = join(process.cwd(), 'listen', 'fixture');

function powerOnline(): string {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance -Namespace root/WMI -ClassName BatteryStatus).PowerOnline'])
      .toString()
      .trim();
  } catch {
    return 'unknown';
  }
}

for (const model of models) {
  test(`benchmark ${model}`, async ({ browser }) => {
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
    // Node-side heartbeat: never touches the page, so it still prints if the page hangs.
    const beat = setInterval(() => console.log(`  [${Math.round((Date.now() - t0) / 1000)} s] last: ${last}`), 60_000);
    const powerBefore = powerOnline();
    try {
      await page.goto('/');
      await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30_000 });
      await expect(page.locator('#env')).not.toHaveText(/Checking/);
      const env = await page.locator('#env').innerText();
      await page.locator('details.advanced summary').click(); // #backend lives inside the collapsed <details>
      await page.locator('#backend').selectOption(backend);
      await page.locator('#file').setInputFiles(join(FIX, 'mix.wav'));
      await expect(page.locator('#song-info')).toContainText('0:40');
      await page.locator('#bench-open').click();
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
      await expect(page.locator('#progress')).toBeHidden({ timeout: timeoutMin * 60_000 - 60_000 });

      const inst = readFileSync(join(FIX, 'inst.wav')).toString('base64');
      const voc = readFileSync(join(FIX, 'vocal.wav')).toString('base64');
      const mix = readFileSync(join(FIX, 'mix.wav')).toString('base64');
      const { row, audio } = await page.evaluate(
        async ({ inst, voc, mix, start, saveAudio }) => {
          const dec = async (b64: string) => {
            const bin = atob(b64);
            const u8 = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
            const ab = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(u8.buffer);
            return [ab.getChannelData(0), ab.getChannelData(1)];
          };
          const snr = (ref: Float32Array[], est: Float32Array[], off: number) => {
            let s = 0;
            let e = 0;
            for (let c = 0; c < 2; c++) {
              for (let i = 0; i < est[c].length && off + i < ref[c].length; i++) {
                const r = ref[c][off + i];
                s += r * r;
                e += (r - est[c][i]) ** 2;
              }
            }
            return 10 * Math.log10(s / e);
          };
          type Row = Record<string, unknown> & { instrumental?: Float32Array[]; vocals?: Float32Array[] };
          const k = (window as unknown as { __karaoke: { state: { benchRows: Row[] } } }).__karaoke;
          const r = k.state.benchRows[0];
          // 16-bit stereo 44.1 kHz WAV -> base64 (chunked so String.fromCharCode never gets a huge arg list)
          const wavB64 = (ch: Float32Array[]) => {
            const n = ch[0].length;
            const buf = new ArrayBuffer(44 + n * 4);
            const dv = new DataView(buf);
            const str = (o: number, s: string) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
            str(0, 'RIFF');
            dv.setUint32(4, 36 + n * 4, true);
            str(8, 'WAVEfmt ');
            dv.setUint32(16, 16, true);
            dv.setUint16(20, 1, true);
            dv.setUint16(22, 2, true);
            dv.setUint32(24, 44100, true);
            dv.setUint32(28, 44100 * 4, true);
            dv.setUint16(32, 4, true);
            dv.setUint16(34, 16, true);
            str(36, 'data');
            dv.setUint32(40, n * 4, true);
            for (let i = 0; i < n; i++) {
              for (let c = 0; c < 2; c++) {
                const v = Math.max(-1, Math.min(1, ch[c][i] || 0));
                dv.setInt16(44 + i * 4 + c * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
              }
            }
            const u8 = new Uint8Array(buf);
            let s = '';
            for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
            return btoa(s);
          };
          const out: Record<string, unknown> = { ...r };
          delete out.instrumental;
          delete out.vocals;
          delete out.live;
          const audio: { karaoke?: string; vocals?: string; original?: string } = {};
          if (r.instrumental && r.vocals) {
            const [ri, rv, rm] = await Promise.all([dec(inst), dec(voc), dec(mix)]);
            const off = Math.floor(start * 44100);
            const n = r.instrumental[0].length;
            if (saveAudio) {
              audio.karaoke = wavB64(r.instrumental);
              audio.vocals = wavB64(r.vocals);
              audio.original = wavB64([rm[0].subarray(off, off + n), rm[1].subarray(off, off + n)]);
            }
            out.snrBaselineDb = snr(ri, [rm[0].subarray(off, off + n), rm[1].subarray(off, off + n)], off);
            out.snrInstrumentalDb = snr(ri, r.instrumental, off);
            // Same score for the other construction: (mix − vocal stem) vs the true instrumental.
            const sub = [0, 1].map((c) => {
              const o = new Float32Array(n);
              for (let i = 0; i < n; i++) o[i] = rm[c][off + i] - r.vocals![c][i];
              return o;
            });
            out.snrSubtractDb = snr(ri, sub, off);
            out.snrVocalDb = snr(rv, r.vocals, off);
          }
          return { row: out, audio };
        },
        { inst, voc, mix, start, saveAudio },
      );
      if (saveAudio && audio.karaoke && audio.vocals) {
        mkdirSync(listenDir, { recursive: true });
        writeFileSync(join(listenDir, `${model}_karaoke.wav`), Buffer.from(audio.karaoke, 'base64'));
        writeFileSync(join(listenDir, `${model}_vocals.wav`), Buffer.from(audio.vocals, 'base64'));
        if (audio.original) writeFileSync(join(listenDir, 'original_clip.wav'), Buffer.from(audio.original, 'base64'));
        console.log(`  saved listen/fixture/${model}_karaoke.wav + ${model}_vocals.wav`);
      }
      const report = {
        date: new Date().toISOString(),
        env,
        backendRequested: backend,
        clip: { startSec: start, lengthSec: Number(len), source: 'tests/fixtures/mix.wav (synthetic band + SAPI TTS voice)' },
        mainsPower: { before: powerBefore, after: powerOnline() },
        totalWallSec: Math.round((Date.now() - t0) / 1000),
        row,
        log: lines,
      };
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, `${model}.json`), JSON.stringify(report, null, 2));
      const f = (x: unknown, d = 1) => (typeof x === 'number' ? x.toFixed(d) : '—');
      const r = row as Record<string, unknown>;
      console.log(
        `RESULT ${model} ${r.precision} ${r.state} on=${r.backendUsed ?? '—'} dl=${f((r.downloadMs as number) / 1000)}s ` +
          `compile=${f((r.compileMs as number) / 1000)}s sep=${f((r.separateMs as number) / 1000)}s rtf=${f(r.rtf, 2)} ` +
          `SNRinst=${f(r.snrInstrumentalDb)}dB SNRsub=${f(r.snrSubtractDb)}dB (base ${f(r.snrBaselineDb)}) SNRvoc=${f(r.snrVocalDb)}dB ${r.error ?? ''}`,
      );
      expect(r.state).toBe('done');
    } catch (err) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(
        join(outDir, `${model}.json`),
        JSON.stringify({ date: new Date().toISOString(), model, backendRequested: backend, failed: String(err), lastPhase: last, log: lines }, null, 2),
      );
      console.log(`RESULT ${model} FAILED after ${Math.round((Date.now() - t0) / 1000)} s; last phase: ${last}`);
      throw err;
    } finally {
      clearInterval(beat);
      await context.close().catch(() => {});
    }
  });
}
