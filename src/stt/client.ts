/** Main-thread handle on the Whisper worker: load a model, transcribe one window, cancel by stopping the worker. */
import { sttDtype, sttModelInfo, type SttChunk, type SttKind, type SttModelId } from '../lib/stt';
import type { WorkerIn, WorkerOut } from './worker';

/** Cache Storage bucket transformers.js keeps model files in. */
export const STT_CACHE_NAME = 'transformers-cache';
const CACHED_KEY = 'bk.stt.cached';

interface Pending {
  resolve(m: WorkerOut): void;
  reject(e: Error): void;
  onProgress?: (loaded: number, total: number) => void;
}

type Request =
  | { type: 'load'; repo: string; device: 'webgpu' | 'wasm'; dtype: Record<string, string>; threads: number }
  | { type: 'transcribe'; audio: Float32Array; language: string | null; options?: Record<string, unknown> }
  | { type: 'detect'; audio: Float32Array };

function abortError(): Error {
  const e = new Error('Cancelled');
  e.name = 'AbortError';
  return e;
}

export class Transcriber {
  private worker: Worker | null = null;
  private loadedKey: string | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();

  /** The model that is loaded now, if any ("base|f16"). */
  get loaded(): string | null {
    return this.loadedKey;
  }

  private spawn(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WorkerOut>) => {
      const m = e.data;
      const p = this.pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') {
        p.onProgress?.(m.loaded, m.total);
        return;
      }
      this.pending.delete(m.id);
      if (m.type === 'error') p.reject(new Error(m.message));
      else p.resolve(m);
    };
    w.onerror = (e) => this.fail(new Error(e.message || 'The speech worker crashed.'));
    this.worker = w;
    return w;
  }

  private fail(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.stop();
  }

  /** Throw the worker away (the only way to interrupt a running decode). The next call starts a fresh one. */
  stop(): void {
    this.worker?.terminate();
    this.worker = null;
    this.loadedKey = null;
  }

  private call(msg: Request, signal?: AbortSignal, onProgress?: Pending['onProgress'], transfer: Transferable[] = []): Promise<WorkerOut> {
    if (signal?.aborted) return Promise.reject(abortError());
    const id = ++this.seq;
    const w = this.spawn();
    return new Promise<WorkerOut>((resolve, reject) => {
      const onAbort = () => {
        this.pending.delete(id);
        this.stop();
        reject(abortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: (m) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(m);
        },
        reject: (e) => {
          signal?.removeEventListener('abort', onAbort);
          reject(e);
        },
        onProgress,
      });
      w.postMessage({ ...msg, id } as WorkerIn, transfer);
    });
  }

  /** Load (or reuse) a Whisper model. `onProgress` gets bytes while the files download. */
  async load(model: SttModelId, kind: SttKind, onProgress: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<void> {
    const key = `${model}|${kind}`;
    if (this.loadedKey === key && this.worker) return;
    const threads = globalThis.crossOriginIsolated ? Math.min(4, Math.max(1, navigator.hardwareConcurrency || 1)) : 1;
    await this.call(
      { type: 'load', repo: sttModelInfo(model).repo, device: kind === 'cpu' ? 'wasm' : 'webgpu', dtype: sttDtype(model, kind), threads },
      signal,
      onProgress,
    );
    this.loadedKey = key;
    markCached(key);
  }

  async transcribe(audio: Float32Array, language: string | null, signal?: AbortSignal, options?: Record<string, unknown>): Promise<SttChunk[]> {
    const m = await this.call({ type: 'transcribe', audio, language, options }, signal, undefined, [audio.buffer]);
    return m.type === 'result' ? m.chunks : [];
  }

  /** The language Whisper hears in this window (a Whisper code such as "ml"), or null when it cannot tell. */
  async detectLanguage(audio: Float32Array, signal?: AbortSignal): Promise<string | null> {
    const m = await this.call({ type: 'detect', audio }, signal, undefined, [audio.buffer]);
    return m.type === 'language' ? m.code : null;
  }

  async unload(): Promise<void> {
    this.stop();
  }
}

export const transcriber = new Transcriber();

// ---------- what is already downloaded ----------

function cachedSet(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(CACHED_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

function markCached(key: string): void {
  const s = cachedSet();
  s.add(key);
  try {
    localStorage.setItem(CACHED_KEY, JSON.stringify([...s]));
  } catch {
    /* only the "downloaded" hint is lost */
  }
}

/** Was this model loaded here before, so its files are in the browser cache? */
export function isSttCached(model: SttModelId, kind: SttKind): boolean {
  return cachedSet().has(`${model}|${kind}`);
}

/** Delete every downloaded speech model. */
export async function clearSttCache(): Promise<void> {
  transcriber.stop();
  try {
    localStorage.removeItem(CACHED_KEY);
  } catch {
    /* nothing to forget */
  }
  if (typeof caches !== 'undefined') await caches.delete(STT_CACHE_NAME).catch(() => false);
}
