import { Separator, type ModelType, type SeparationResult } from 'unblend';
import type { BackendChoice, Precision } from './models';

export type LoadPhase = 'download' | 'compile';

export interface LoadEvent {
  phase: LoadPhase;
  loaded: number;
  total: number;
  source?: 'cache' | 'network';
}

export interface SeparateEvent {
  /** Completed fraction in [0, 1]. */
  fraction: number;
  segIdx: number;
  totalSegs: number;
}

export interface LoadTimings {
  /** ms spent receiving model bytes (network or cache). */
  downloadMs: number;
  downloadSource: 'cache' | 'network' | 'unknown';
  /** ms spent creating the ONNX session (includes a failed WebGPU attempt before WASM fallback). */
  compileMs: number;
  totalMs: number;
}

export interface EngineKey {
  model: ModelType;
  precision: Precision;
  backend: BackendChoice;
}

function keyString(k: EngineKey): string {
  return `${k.model}|${k.precision}|${k.backend}`;
}

/**
 * Owns at most one loaded unblend Separator and reuses it across songs while
 * the model/precision/backend stay the same. A cancelled or failed separation
 * invalidates the Separator (unblend's rule), so it is dropped and reloaded.
 */
export class Engine {
  private sep: Separator | null = null;
  private key: string | null = null;
  private wasmPaths: string | undefined;

  constructor(opts: { wasmPaths?: string } = {}) {
    this.wasmPaths = opts.wasmPaths;
  }

  get loaded(): Separator | null {
    return this.sep;
  }

  isLoaded(k: EngineKey): boolean {
    return this.sep !== null && this.key === keyString(k);
  }

  /** Load (or reuse) a separator. Returns timings; zeros when reused. */
  async load(k: EngineKey, onEvent: (e: LoadEvent) => void, signal?: AbortSignal): Promise<LoadTimings> {
    if (this.isLoaded(k)) {
      return { downloadMs: 0, downloadSource: 'cache', compileMs: 0, totalMs: 0 };
    }
    await this.unload();
    const t0 = performance.now();
    let tDownloadStart = -1;
    let tCompile = -1;
    let source: LoadTimings['downloadSource'] = 'unknown';
    const sep = await Separator.load(k.model, {
      backend: k.backend === 'wasm' ? 'wasm' : 'webgpu',
      precision: k.precision,
      wasmPaths: this.wasmPaths,
      numThreads: globalThis.crossOriginIsolated ? Math.min(4, Math.max(1, navigator.hardwareConcurrency || 1)) : 1,
      signal,
      onProgress: (phase, loaded, total, src) => {
        const now = performance.now();
        if (phase === 'download') {
          if (tDownloadStart < 0) tDownloadStart = now;
          if (src) source = src;
        } else if (tCompile < 0) {
          tCompile = now;
        }
        onEvent({ phase, loaded, total, source: src });
      },
    });
    const t1 = performance.now();
    this.sep = sep;
    this.key = keyString(k);
    const dlStart = tDownloadStart < 0 ? t0 : tDownloadStart;
    const compileStart = tCompile < 0 ? t1 : tCompile;
    return {
      downloadMs: Math.max(0, compileStart - dlStart),
      downloadSource: source,
      compileMs: Math.max(0, t1 - compileStart),
      totalMs: t1 - t0,
    };
  }

  async separate(
    buffer: AudioBuffer,
    opts: { shifts: number; onEvent: (e: SeparateEvent) => void; signal?: AbortSignal },
  ): Promise<SeparationResult> {
    const sep = this.sep;
    if (!sep) throw new Error('No model loaded');
    try {
      return await sep.separate(buffer, {
        shifts: opts.shifts,
        signal: opts.signal,
        onProgress: (p) => opts.onEvent({ fraction: p.fraction, segIdx: p.segIdx, totalSegs: p.totalSegs }),
      });
    } catch (err) {
      // unblend invalidates the instance on abort or any worker failure.
      this.sep = null;
      this.key = null;
      sep.unload().catch(() => {});
      throw err;
    }
  }

  async unload(): Promise<void> {
    const sep = this.sep;
    this.sep = null;
    this.key = null;
    if (sep) await sep.unload().catch(() => {});
  }
}
