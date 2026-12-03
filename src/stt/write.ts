/** Write the lyrics out from the vocals: walk the song in Whisper-sized windows and collect the phrases. */
import type { LrcLine } from '../lib/lrc';
import type { Stereo } from '../lib/mix';
import { STT_RATE, WINDOW_S, expectedDownloadBytes, findVoice, isDegenerate, progressFraction, tidyLines, windowLines, type SttChunk, type SttKind, type SttModelId } from '../lib/stt';
import { settings, st } from '../state';
import { transcriber } from './client';

/** GPU with fp16 shaders, GPU without, or CPU only: decides which model files are fetched. */
export function sttKind(): SttKind {
  const env = st.env;
  const gpu = env !== null && env.webgpu && settings.backend !== 'wasm';
  if (!gpu) return 'cpu';
  return env.shaderF16 ? 'f16' : 'f32';
}

export interface WriteProgress {
  stage: 'download' | 'listen';
  /** 0–1 within the stage. */
  fraction: number;
  /** Bytes (download) or seconds (listen). */
  loaded: number;
  total: number;
}

export interface WriteOptions {
  model: SttModelId;
  /** Whisper language code, or "auto". */
  language: string;
  onProgress(p: WriteProgress): void;
  /** Lines found so far (cleaned), after each window. */
  onLines(lines: LrcLine[]): void;
  /** Called once when the language was chosen by listening (language "auto"). */
  onLanguage?(code: string | null): void;
  signal?: AbortSignal;
  /** Extra generation options for Whisper (experiments, retries). */
  generate?: Record<string, unknown>;
}

/** One window of the stereo vocals → 16 kHz mono (the browser's own resampler does the filtering). */
export async function windowTo16k(vocals: Stereo, rate: number, startSec: number, lengthSec: number): Promise<Float32Array> {
  const a = Math.round(startSec * rate);
  const n = Math.max(1, Math.min(vocals[0].length - a, Math.round(lengthSec * rate)));
  const buf = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: rate });
  buf.copyToChannel(vocals[0].subarray(a, a + n) as Float32Array<ArrayBuffer>, 0);
  buf.copyToChannel(vocals[1].subarray(a, a + n) as Float32Array<ArrayBuffer>, 1);
  const out = new OfflineAudioContext(1, Math.max(1, Math.round((n / rate) * STT_RATE)), STT_RATE);
  const src = out.createBufferSource();
  src.buffer = buf;
  src.connect(out.destination);
  src.start();
  const rendered = await out.startRendering();
  return rendered.getChannelData(0).slice();
}

/** Whisper's language guess: listen to up to three voiced windows spread over the song and take the most common answer. */
async function detectSungLanguage(vocals: Stereo, rate: number, total: number, o: WriteOptions): Promise<string | null> {
  const votes = new Map<string, number>();
  const seen = new Set<number>();
  for (const from of [0, total / 3, (2 * total) / 3]) {
    const voice = findVoice(vocals[0], vocals[1], rate, from);
    if (voice === null) continue;
    const start = Math.max(0, voice - 0.3);
    const key = Math.round(start / WINDOW_S);
    if (seen.has(key)) continue;
    seen.add(key);
    const audio = await windowTo16k(vocals, rate, start, Math.min(WINDOW_S, total - start));
    const code = await transcriber.detectLanguage(audio, o.signal);
    if (code) votes.set(code, (votes.get(code) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [code, n] of votes) if (best === null || n > (votes.get(best) ?? 0)) best = code;
  return best;
}

/** Sampling settings for the retries (Whisper's own "temperature fallback" for a window it got stuck on). */
const RETRIES: readonly Record<string, unknown>[] = [
  { do_sample: true, temperature: 0.4, no_repeat_ngram_size: 3 },
  { do_sample: true, temperature: 0.8, no_repeat_ngram_size: 3 },
];

/** One window: decode, and when the text loops, try again with some randomness; never keep looping text. */
async function decodeWindow(audio: Float32Array, language: string | null, o: WriteOptions): Promise<SttChunk[]> {
  let chunks = await transcriber.transcribe(audio.slice(), language, o.signal, o.generate);
  for (const retry of RETRIES) {
    if (!chunks.some((c) => isDegenerate(c.text))) break;
    chunks = await transcriber.transcribe(audio.slice(), language, o.signal, { ...o.generate, ...retry });
  }
  return chunks.filter((c) => !isDegenerate(c.text));
}

/**
 * Listen to the vocals and return timed lyric lines. Skips stretches where nobody sings,
 * and restarts each window where the last finished phrase ended.
 */
export async function writeLyrics(vocals: Stereo, rate: number, o: WriteOptions): Promise<LrcLine[]> {
  const total = vocals[0].length / rate;
  const kind = sttKind();
  // The library's own "total" counts files it does not fetch, so measure against the known download size.
  const expected = expectedDownloadBytes(o.model, kind);
  await transcriber.load(o.model, kind, (loaded) => o.onProgress({ stage: 'download', fraction: Math.min(1, loaded / expected), loaded: Math.min(loaded, expected), total: expected }), o.signal);

  let language: string | null = o.language === 'auto' ? null : o.language;
  if (o.language === 'auto') {
    language = await detectSungLanguage(vocals, rate, total, o);
    o.onLanguage?.(language);
  }

  const found: LrcLine[] = [];
  let cursor = 0;
  let guard = Math.ceil(total) + 10; // every window moves forward at least one second
  o.onProgress({ stage: 'listen', fraction: 0, loaded: 0, total });
  while (cursor < total && guard-- > 0) {
    if (o.signal?.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    const voice = findVoice(vocals[0], vocals[1], rate, cursor);
    if (voice === null) break;
    const start = Math.max(cursor, voice - 0.3);
    const len = Math.min(WINDOW_S, total - start);
    if (len < 0.5) break;
    const audio = await windowTo16k(vocals, rate, start, len);
    const chunks = await decodeWindow(audio, language, o);
    const { lines, advance } = windowLines(chunks, start, len);
    found.push(...lines);
    cursor = start + advance;
    o.onLines(tidyLines(found));
    o.onProgress({ stage: 'listen', fraction: progressFraction(cursor, total), loaded: Math.min(cursor, total), total });
  }
  o.onProgress({ stage: 'listen', fraction: 1, loaded: total, total });
  return tidyLines(found);
}
