/** User settings: shape, defaults, validation. Pure (no browser or unblend imports) so it is unit-tested. */
import { DEFAULT_STT_MODEL, isSttLanguage, isSttModel, type SttModelId } from './stt';

export type Level = 'simple' | 'pro';
export type PrecisionSetting = 'auto' | 'fp16' | 'fp32';
export type BackendSetting = 'auto' | 'webgpu' | 'wasm';
export type MethodSetting = 'auto' | 'subtract' | 'stems';
export type LyricsSetting = 'online' | 'off';

export interface Settings {
  level: Level;
  /** unblend model id. */
  model: string;
  /** Quality passes: 1, 2 or 4. */
  shifts: number;
  precision: PrecisionSetting;
  backend: BackendSetting;
  method: MethodSetting;
  /** Vocals left in the karaoke track, 0–100 %. */
  vlevel: number;
  /** Offer the vocals as a separate download. */
  vocals: boolean;
  /** Keep each instrument stem so it can be played solo and downloaded. */
  stems: boolean;
  lyrics: LyricsSetting;
  /** Whisper size used by "Write the lyrics out". */
  sttModel: SttModelId;
  /** Whisper language code, or "auto". */
  sttLang: string;
  /** Keep each finished song in this browser for a day (the library). */
  keepSongs: boolean;
}

/** Smallest model: 27 MB. Chosen by Shreyas as the default (2026-12-03). */
export const DEFAULT_MODEL_ID = 'scnet_small';

/** Models shown in Simple mode, lightest first. */
export const SIMPLE_MODELS: readonly string[] = ['scnet_small', 'htdemucs', 'scnet_xl_wide_v5'];
/** Quality passes offered in Simple mode. */
export const SIMPLE_SHIFTS: readonly number[] = [1, 2];
export const ALL_SHIFTS: readonly number[] = [1, 2, 4];

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  level: 'simple',
  model: DEFAULT_MODEL_ID,
  shifts: 1,
  precision: 'auto',
  backend: 'auto',
  method: 'auto',
  vlevel: 0,
  vocals: true,
  stems: false,
  lyrics: 'online',
  sttModel: DEFAULT_STT_MODEL,
  sttLang: 'auto',
  keepSongs: true,
};

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

/** Turn whatever was stored (or nothing) into a complete, valid Settings object. */
export function sanitizeSettings(raw: unknown, isModel: (id: unknown) => boolean): Settings {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_SETTINGS;
  const vl = typeof r.vlevel === 'number' && Number.isFinite(r.vlevel) ? Math.round(Math.max(0, Math.min(100, r.vlevel)) / 5) * 5 : d.vlevel;
  return {
    level: oneOf(r.level, ['simple', 'pro'], d.level),
    model: isModel(r.model) ? (r.model as string) : d.model,
    shifts: ALL_SHIFTS.includes(r.shifts as number) ? (r.shifts as number) : d.shifts,
    precision: oneOf(r.precision, ['auto', 'fp16', 'fp32'], d.precision),
    backend: oneOf(r.backend, ['auto', 'webgpu', 'wasm'], d.backend),
    method: oneOf(r.method, ['auto', 'subtract', 'stems'], d.method),
    vlevel: vl,
    vocals: typeof r.vocals === 'boolean' ? r.vocals : d.vocals,
    stems: typeof r.stems === 'boolean' ? r.stems : d.stems,
    lyrics: oneOf(r.lyrics, ['online', 'off'], d.lyrics),
    sttModel: isSttModel(r.sttModel) ? r.sttModel : d.sttModel,
    sttLang: isSttLanguage(r.sttLang) ? r.sttLang : d.sttLang,
    keepSongs: typeof r.keepSongs === 'boolean' ? r.keepSongs : d.keepSongs,
  };
}

/**
 * True when Simple mode would be hiding a setting that differs from what Simple
 * can express (a Professional choice is still in effect).
 */
export function isCustom(s: Settings): boolean {
  return (
    !SIMPLE_MODELS.includes(s.model) ||
    !SIMPLE_SHIFTS.includes(s.shifts) ||
    s.precision !== 'auto' ||
    s.backend !== 'auto' ||
    s.method !== 'auto' ||
    s.vlevel !== 0 ||
    s.stems
  );
}

/** Reset every setting except the Simple/Professional level. */
export function resetSettings(s: Settings): Settings {
  return { ...DEFAULT_SETTINGS, level: s.level };
}
