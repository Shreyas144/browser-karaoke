/**
 * Whisper in a worker (transformers.js). One window of vocals in, phrases with times out.
 * The page walks the song window by window (src/stt/write.ts); this file only listens.
 *
 * transformers.js brings its own onnxruntime-web (a different version from the one
 * unblend pins), so its .wasm is copied into the build and used from there, never from a CDN.
 */
import { env, pipeline } from '@huggingface/transformers';
import ortMjs from '../../node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from '../../node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm?url';
import type { SttChunk } from '../lib/stt';

export type WorkerIn =
  | { type: 'load'; id: number; repo: string; device: 'webgpu' | 'wasm'; dtype: Record<string, string>; threads: number }
  | { type: 'transcribe'; id: number; audio: Float32Array; language: string | null; options?: Record<string, unknown> }
  | { type: 'detect'; id: number; audio: Float32Array }
  | { type: 'unload'; id: number };

export type WorkerOut =
  | { type: 'progress'; id: number; loaded: number; total: number }
  | { type: 'loaded'; id: number }
  | { type: 'result'; id: number; chunks: SttChunk[] }
  | { type: 'language'; id: number; code: string | null }
  | { type: 'error'; id: number; message: string };

/** The parts of a transformers.js pipeline that language detection needs. */
interface Asr {
  (audio: Float32Array, options: Record<string, unknown>): Promise<{ text: string; chunks?: SttChunk[] }>;
  dispose?: () => Promise<void>;
  processor: (audio: Float32Array) => Promise<{ input_features: unknown }>;
  model: {
    generation_config: { decoder_start_token_id?: number; lang_to_id?: Record<string, number> };
    generate(options: Record<string, unknown>): Promise<unknown>;
  };
}

/**
 * Which language is sung? transformers.js cannot say (it silently assumes English), so ask the
 * model itself: after <|startoftranscript|> its first word is the language token.
 */
async function detectLanguage(a: Asr, audio: Float32Array): Promise<string | null> {
  const cfg = a.model.generation_config;
  const start = cfg.decoder_start_token_id;
  const ids = cfg.lang_to_id;
  if (start === undefined || !ids) return null;
  const features = await a.processor(audio);
  const out = (await a.model.generate({ inputs: features.input_features, decoder_input_ids: [start], max_new_tokens: 1, return_timestamps: false })) as {
    tolist?: () => unknown;
    sequences?: { tolist(): unknown };
  };
  const rows = (out.sequences ?? out).tolist?.() as (number | bigint)[][] | undefined;
  const token = Number(rows?.[0]?.[rows[0].length - 1]);
  for (const [name, id] of Object.entries(ids)) {
    if (id === token) return name.replace(/^<\|/, '').replace(/\|>$/, '');
  }
  return null;
}

const ctx = self as unknown as {
  postMessage(msg: WorkerOut): void;
  onmessage: ((e: MessageEvent<WorkerIn>) => void) | null;
};

env.allowLocalModels = false;
env.useBrowserCache = true;

let asr: Asr | null = null;

async function unload(): Promise<void> {
  const a = asr;
  asr = null;
  await a?.dispose?.().catch(() => {});
}

ctx.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      await unload();
      const wasm = env.backends.onnx.wasm;
      if (wasm) {
        wasm.wasmPaths = { mjs: new URL(ortMjs, self.location.href).href, wasm: new URL(ortWasm, self.location.href).href };
        wasm.numThreads = m.threads;
      }
      let lastSent = 0;
      asr = (await pipeline('automatic-speech-recognition', m.repo, {
        device: m.device,
        dtype: m.dtype as never,
        progress_callback: (p: { status: string; loaded?: number; total?: number }) => {
          if (p.status !== 'progress_total') return;
          const now = performance.now();
          if (now - lastSent < 100 && (p.loaded ?? 0) < (p.total ?? 1)) return;
          lastSent = now;
          ctx.postMessage({ type: 'progress', id: m.id, loaded: p.loaded ?? 0, total: p.total ?? 0 });
        },
      })) as unknown as Asr;
      ctx.postMessage({ type: 'loaded', id: m.id });
    } else if (m.type === 'transcribe') {
      if (!asr) throw new Error('The speech model is not loaded.');
      const options: Record<string, unknown> = { task: 'transcribe', return_timestamps: true, ...m.options };
      if (m.language) options.language = m.language;
      const out = await asr(m.audio, options);
      ctx.postMessage({ type: 'result', id: m.id, chunks: out.chunks ?? (out.text.trim() ? [{ text: out.text, timestamp: [0, null] }] : []) });
    } else if (m.type === 'detect') {
      if (!asr) throw new Error('The speech model is not loaded.');
      ctx.postMessage({ type: 'language', id: m.id, code: await detectLanguage(asr, m.audio) });
    } else if (m.type === 'unload') {
      await unload();
      ctx.postMessage({ type: 'loaded', id: m.id });
    }
  } catch (err) {
    ctx.postMessage({ type: 'error', id: m.id, message: err instanceof Error ? err.message : String(err) });
  }
};
