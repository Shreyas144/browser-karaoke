/** Shared app state and singletons. UI modules import from here, never from each other's internals. */
import type { ModelType } from 'unblend';
import { TrackPlayer } from './audio/player';
import { Engine } from './engine/runner';
import { isModelType, type Precision } from './engine/models';
import type { EnvInfo } from './engine/env';
import type { BenchRow, SavedBench } from './bench/bench';
import { sanitizeSettings, type Level, type Settings } from './lib/settings';
import type { InstrumentalMode, Stereo } from './lib/mix';

export const SETTINGS_KEY = 'bk.settings.v2';
export const BENCH_KEY = 'bk.bench.v1';

export function loadJson<T>(key: string): T | null {
  try {
    const s = localStorage.getItem(key);
    return s ? (JSON.parse(s) as T) : null;
  } catch {
    return null;
  }
}
export function saveJson(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable: settings just will not persist */
  }
}

/** The current options. Mutate through `updateSettings` so they are saved. */
export const settings: Settings = sanitizeSettings(loadJson(SETTINGS_KEY), isModelType);

export function updateSettings(patch: Partial<Settings>): void {
  Object.assign(settings, patch);
  saveJson(SETTINGS_KEY, settings);
}

export type ViewName = 'add' | 'work' | 'done';

/** What the user gave us. */
export interface Source {
  kind: 'file' | 'video' | 'youtube';
  /** File name, or the video title once known. */
  name: string;
  size: number;
  /** Seconds; 0 until known. */
  duration: number;
  file?: File;
  ytId?: string;
  /** Text used to look up lyrics. */
  query: string;
  /** Longer than the 10-minute limit (found from metadata before decoding). */
  tooLong?: boolean;
}

/** The settings and facts of one finished run (what the Done page describes). */
export interface RunInfo {
  model: ModelType;
  precision: Precision;
  backend: 'webgpu' | 'wasm';
  method: InstrumentalMode;
  shifts: number;
  /** Vocals left in the karaoke track, 0–100. */
  vlevel: number;
  level: Level;
  /** Offer the vocals as a download. */
  offerVocals: boolean;
  wallMs: number;
  loadMs: number;
  songSeconds: number;
}

export interface RunResult extends RunInfo {
  /** Karaoke base track and the vocals (views onto the player's AudioBuffers). */
  instrumental: Stereo;
  vocals: Stereo;
  /** Per-instrument stems, only when the run kept them. */
  stems: Record<string, Stereo>;
}

export const st = {
  view: 'add' as ViewName,
  src: null as Source | null,
  /** Decoded audio of `audioFor`; reused by Redo and Compare. */
  audio: null as AudioBuffer | null,
  audioFor: null as Source | null,
  env: null as EnvInfo | null,
  cached: new Set<string>(),
  bench: loadJson<Record<string, SavedBench>>(BENCH_KEY) ?? {},
  benchRows: [] as BenchRow[],
  /** Set while a run or a comparison is working. */
  busy: null as AbortController | null,
  result: null as RunResult | null,
};

export const engine = new Engine();
export const player = new TrackPlayer();

/** "scnet_small|fp16" — key of measured speeds. */
export function benchKey(model: ModelType, precision: Precision): string {
  return `${model}|${precision}`;
}

export function shaderF16(): boolean {
  return st.env?.shaderF16 ?? false;
}

/** The GPU path is unavailable (no WebGPU, or the user chose the CPU). */
export function gpuUnavailable(): boolean {
  return (st.env !== null && !st.env.webgpu) || settings.backend === 'wasm';
}
