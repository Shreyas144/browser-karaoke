/**
 * Writing lyrics out from the vocals (speech-to-text): the parts that need no browser.
 *
 * Whisper listens to 30-second windows. We walk the vocals window by window
 * (like OpenAI's own long-audio loop): skip silence, decode a window, then start
 * the next one where the last finished phrase ended. This file holds the model
 * catalogue, the language list, the silence scan, window bookkeeping and the
 * clean-up of Whisper's habits (loops, "[Music]", "Thanks for watching").
 */
import type { LrcLine } from './lrc';

/** What Whisper listens to at once. */
export const WINDOW_S = 30;
/** Whisper wants 16 kHz mono. */
export const STT_RATE = 16000;

export type SttModelId = 'base' | 'small' | 'turbo';

export interface SttModelInfo {
  id: SttModelId;
  label: string;
  repo: string;
  blurb: string;
  /** Download size in MB per precision set (GPU with fp16 shaders, GPU without, CPU). */
  mb: { f16: number; f32: number; cpu: number };
}

/** Sizes are the .onnx files transformers.js fetches for each choice (checked on Hugging Face, 2026-12-03). */
export const STT_MODELS: readonly SttModelInfo[] = [
  { id: 'base', label: 'Fast', repo: 'onnx-community/whisper-base', blurb: 'Quick, makes more mistakes.', mb: { f16: 165, f32: 206, cpu: 77 } },
  { id: 'small', label: 'Better', repo: 'onnx-community/whisper-small', blurb: 'A good balance.', mb: { f16: 410, f32: 586, cpu: 250 } },
  { id: 'turbo', label: 'Best', repo: 'onnx-community/whisper-large-v3-turbo', blurb: 'Most accurate; the best bet for songs not in English.', mb: { f16: 564, f32: 759, cpu: 1085 } },
];

export const DEFAULT_STT_MODEL: SttModelId = 'small';

/** Bytes a first download fetches: the model files plus the tokenizer and settings (about 4 MB). */
export function expectedDownloadBytes(id: SttModelId, kind: SttKind): number {
  return (sttModelInfo(id).mb[kind] + 4) * 1_000_000;
}

export function isSttModel(v: unknown): v is SttModelId {
  return STT_MODELS.some((m) => m.id === v);
}

export function sttModelInfo(id: SttModelId): SttModelInfo {
  return STT_MODELS.find((m) => m.id === id) ?? STT_MODELS[1];
}

/** Whisper language codes offered in the picker ("auto" lets Whisper guess). */
export const STT_LANGUAGES: readonly { code: string; label: string }[] = [
  { code: 'auto', label: 'Detect automatically' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'kn', label: 'Kannada' },
  { code: 'bn', label: 'Bengali' },
  { code: 'mr', label: 'Marathi' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ur', label: 'Urdu' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ar', label: 'Arabic' },
  { code: 'ru', label: 'Russian' },
];

/** Which number formats the machine can run: GPU with fp16 shaders, GPU without, or CPU only. */
export type SttKind = 'f16' | 'f32' | 'cpu';

/** The files transformers.js should fetch for the encoder and the (merged) decoder. */
export function sttDtype(id: SttModelId, kind: SttKind): { encoder_model: string; decoder_model_merged: string } {
  if (kind === 'cpu') return { encoder_model: 'q8', decoder_model_merged: 'q8' };
  if (id === 'turbo') return kind === 'f16' ? { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' } : { encoder_model: 'q4', decoder_model_merged: 'q4' };
  return { encoder_model: kind === 'f16' ? 'fp16' : 'fp32', decoder_model_merged: 'q4' };
}

export function isSttLanguage(v: unknown): v is string {
  return STT_LANGUAGES.some((l) => l.code === v);
}

// ---------- silence scan ----------

/** Root-mean-square level of both channels between two sample indexes. */
export function rmsRange(l: Float32Array, r: Float32Array, from: number, to: number): number {
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(l.length, Math.ceil(to));
  if (b <= a) return 0;
  let s = 0;
  for (let i = a; i < b; i++) s += l[i] * l[i] + r[i] * r[i];
  return Math.sqrt(s / (2 * (b - a)));
}

/** Level below which a stretch counts as "nobody is singing" (separated vocals leave faint residue). */
export const VOICE_LEVEL = 0.004;

/**
 * Earliest time at or after `fromSec` where half a second of the vocals is louder than `level`.
 * Null when the rest of the track is quiet. Steps by 0.25 s.
 */
export function findVoice(l: Float32Array, r: Float32Array, rate: number, fromSec: number, level = VOICE_LEVEL): number | null {
  const block = Math.round(0.5 * rate);
  const step = Math.round(0.25 * rate);
  const end = l.length;
  for (let i = Math.max(0, Math.round(fromSec * rate)); i < end; i += step) {
    if (rmsRange(l, r, i, i + block) > level) return i / rate;
  }
  return null;
}

// ---------- one window ----------

/** What transformers.js returns per phrase: times are seconds inside the window; the end is null when the window cut the phrase off. */
export interface SttChunk {
  text: string;
  timestamp: [number | null, number | null];
}

export interface WindowResult {
  lines: LrcLine[];
  /** Seconds to move forward from the window's start. Always > 0. */
  advance: number;
}

/**
 * Turn one window's phrases into lyric lines (times relative to the song) and decide where the next window starts.
 * A last phrase that was cut off at the window's edge is dropped and decoded again by the next window.
 */
export function windowLines(chunks: readonly SttChunk[], windowStart: number, windowSeconds: number): WindowResult {
  const full = windowSeconds >= WINDOW_S - 0.01;
  const cleaned = chunks.filter((c) => c.text.trim() !== '');
  const last = cleaned[cleaned.length - 1];
  let keep = cleaned;
  let advance = windowSeconds;
  if (full && last && last.timestamp[1] === null && (last.timestamp[0] ?? 0) >= 1) {
    keep = cleaned.slice(0, -1);
    advance = last.timestamp[0] as number;
  }
  const lines: LrcLine[] = [];
  for (const c of keep) {
    const t0 = c.timestamp[0] ?? 0;
    lines.push({ time: round2(windowStart + Math.max(0, t0)), text: c.text.trim() });
  }
  return { lines, advance: Math.max(1, advance) };
}

const round2 = (x: number) => Math.round(x * 100) / 100;

// ---------- clean-up ----------

/** Things Whisper writes when there is nothing to transcribe. */
const PHANTOM =
  /^(thanks? you( so much)?( for watching)?[.!]*|thanks for watching[.!]*|please subscribe.*|subtitles? by.*|amara\.org.*|transcribed by.*|www\..*|you)$/i;

/**
 * Whisper sometimes gets stuck and writes the same few characters over and over for a whole window
 * (it happens with singing it cannot follow). Such text is never lyrics.
 */
export function isDegenerate(text: string): boolean {
  const t = text.trim();
  if (t.length > 400) return true;
  if (/(.)\1{7,}/su.test(t)) return true;
  if (t.length >= 40) {
    const grams = new Set<string>();
    const chars = [...t];
    let total = 0;
    for (let i = 0; i + 4 <= chars.length; i++) {
      grams.add(chars.slice(i, i + 4).join(''));
      total++;
    }
    if (total > 0 && grams.size / total < 0.2) return true;
  }
  const words = t.split(/\s+/).filter(Boolean);
  return words.length >= 8 && new Set(words).size / words.length <= 0.2;
}

/** True when a line is only an annotation, music symbols or a known phantom phrase. */
export function isNoise(text: string): boolean {
  const t = text.trim();
  if (t === '') return true;
  if (/^[\[(（【].*[\])）】]$/.test(t)) return true; // [Music], (applause)
  if (/^[\s♪♫♬🎵🎶*#~._\-–—…]+$/u.test(t)) return true;
  return PHANTOM.test(t);
}

/**
 * Drop noise lines, strip stray note symbols, merge Whisper loops (the same line more than
 * `maxRun` times in a row, which choruses rarely do) and give back sorted lines.
 */
export function tidyLines(lines: readonly LrcLine[], maxRun = 4): LrcLine[] {
  const out: LrcLine[] = [];
  let run = 0;
  for (const l of [...lines].sort((a, b) => a.time - b.time)) {
    const text = l.text.replace(/[♪♫♬🎵🎶]/gu, '').replace(/\s+/g, ' ').trim();
    if (isNoise(text)) continue;
    const prev = out[out.length - 1];
    if (prev && prev.text.toLowerCase() === text.toLowerCase()) {
      run++;
      if (run >= maxRun) continue;
    } else {
      run = 0;
    }
    out.push({ time: l.time, text });
  }
  return out;
}

/** How far through the song the work is, from 0 to 1. */
export function progressFraction(cursor: number, total: number): number {
  if (!(total > 0)) return 0;
  return Math.max(0, Math.min(1, cursor / total));
}
