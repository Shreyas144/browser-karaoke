import type { ModelType } from 'unblend';
import { Engine, type LoadEvent, type SeparateEvent } from '../engine/runner';
import {
  modelInfo,
  resolveInstrumental,
  resolvePrecision,
  type BackendChoice,
  type InstrumentalChoice,
  type Precision,
  type PrecisionChoice,
} from '../engine/models';
import { buildKaraoke, type Stereo } from '../lib/mix';
import { realtimeFactor } from '../lib/format';

export type BenchState = 'pending' | 'loading' | 'separating' | 'done' | 'failed' | 'cancelled';

export interface BenchRow {
  model: ModelType;
  precision: Precision;
  state: BenchState;
  backendUsed?: 'webgpu' | 'wasm';
  downloadMs?: number;
  downloadSource?: 'cache' | 'network' | 'unknown';
  compileMs?: number;
  separateMs?: number;
  /** Seconds of audio per second of separation time (higher = faster). */
  rtf?: number;
  error?: string;
  /** Short karaoke clip for listening. Not persisted. */
  instrumental?: Stereo;
  vocals?: Stereo;
  /** Live progress while running. */
  live?: { phase: string; fraction: number };
  date?: string;
  onMains?: boolean | null;
}

export interface BenchOptions {
  clip: AudioBuffer;
  models: ModelType[];
  precision: PrecisionChoice;
  backend: BackendChoice;
  shifts: number;
  instrumentalMode: InstrumentalChoice;
  shaderF16: boolean;
  onMains: boolean | null;
  signal: AbortSignal;
  onUpdate: (rows: BenchRow[], index: number) => void;
}

/**
 * Run each model on the same clip, one at a time (fresh load, then unload so
 * GPU memory is freed before the next). Failures are recorded, not thrown.
 */
export async function runBenchmark(o: BenchOptions): Promise<BenchRow[]> {
  const rows: BenchRow[] = o.models.map((m) => ({
    model: m,
    precision: resolvePrecision(o.precision, modelInfo(m), o.shaderF16),
    state: 'pending',
  }));
  const engine = new Engine();
  const clipSec = o.clip.duration;
  const t0 = performance.now();
  let lastPhase = '';
  // One console line per phase change (not per progress tick), for diagnosing stalls.
  const log = (row: BenchRow, phase: string) => {
    if (phase === lastPhase) return;
    lastPhase = phase;
    console.info(`[bench] +${((performance.now() - t0) / 1000).toFixed(1)}s ${row.model}/${row.precision}: ${phase}`);
  };
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (o.signal.aborted) {
      row.state = 'cancelled';
      continue;
    }
    row.state = 'loading';
    row.live = { phase: 'Starting', fraction: 0 };
    log(row, 'start');
    o.onUpdate(rows, i);
    try {
      const info = modelInfo(row.model);
      if (o.backend === 'wasm' && info.webgpuRequired) throw new Error('Needs WebGPU (skipped on WASM)');
      const t = await engine.load({ model: row.model, precision: row.precision, backend: o.backend }, (e: LoadEvent) => {
        row.live =
          e.phase === 'download'
            ? { phase: e.source === 'cache' ? 'Reading cache' : 'Downloading', fraction: e.total > 0 ? e.loaded / e.total : 0 }
            : { phase: 'Compiling', fraction: 1 };
        log(row, e.phase === 'download' ? `${row.live.phase} ${Math.floor(row.live.fraction * 10) * 10}%` : row.live.phase);
        o.onUpdate(rows, i);
      }, o.signal);
      row.downloadMs = t.downloadMs;
      row.downloadSource = t.downloadSource;
      row.compileMs = t.compileMs;
      row.backendUsed = engine.loaded?.backend;
      row.state = 'separating';
      row.live = { phase: 'Separating', fraction: 0 };
      log(row, `loaded on ${row.backendUsed} (download ${Math.round(t.downloadMs)} ms, compile ${Math.round(t.compileMs)} ms)`);
      o.onUpdate(rows, i);
      const tSep = performance.now();
      const res = await engine.separate(o.clip, {
        shifts: o.shifts,
        signal: o.signal,
        onEvent: (e: SeparateEvent) => {
          row.live = { phase: `Separating ${e.segIdx}/${e.totalSegs}`, fraction: e.fraction };
          log(row, row.live.phase);
          o.onUpdate(rows, i);
        },
      });
      row.separateMs = performance.now() - tSep;
      row.rtf = realtimeFactor(clipSec, row.separateMs);
      const mix = [0, 1].map((c) => o.clip.getChannelData(Math.min(c, o.clip.numberOfChannels - 1)));
      const k = buildKaraoke(res.stems, mix, resolveInstrumental(o.instrumentalMode, modelInfo(row.model)));
      row.instrumental = k.instrumental;
      row.vocals = k.vocals;
      row.state = 'done';
    } catch (err) {
      row.state = o.signal.aborted ? 'cancelled' : 'failed';
      row.error = o.signal.aborted ? 'Cancelled' : err instanceof Error ? err.message : String(err);
    } finally {
      log(row, `${row.state}${row.error ? `: ${row.error}` : ''}${row.rtf ? ` (${row.rtf.toFixed(2)}x real-time)` : ''}`);
      row.live = undefined;
      row.date = new Date().toISOString();
      row.onMains = o.onMains;
      await engine.unload();
      o.onUpdate(rows, i);
    }
  }
  return rows;
}

/** What gets remembered between visits (no audio). */
export interface SavedBench {
  model: ModelType;
  precision: Precision;
  backendUsed?: 'webgpu' | 'wasm';
  rtf?: number;
  state: BenchState;
  error?: string;
  date?: string;
  onMains?: boolean | null;
}

export function toSaved(r: BenchRow): SavedBench {
  return {
    model: r.model,
    precision: r.precision,
    backendUsed: r.backendUsed,
    rtf: r.rtf,
    state: r.state,
    error: r.error,
    date: r.date,
    onMains: r.onMains,
  };
}
