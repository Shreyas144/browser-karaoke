import { MODEL_ARTIFACTS, MODEL_CONFIGS, type ModelType } from 'unblend';
import type { InstrumentalMode } from '../lib/mix';

export type Precision = 'fp16' | 'fp32';
export type PrecisionChoice = Precision | 'auto';
export type BackendChoice = 'auto' | 'webgpu' | 'wasm';
export type InstrumentalChoice = InstrumentalMode | 'auto';

/**
 * Which karaoke-track construction scored better per model in the 2026-12-02
 * benchmark (docs/SPIKE_RESULTS.md): "song minus vocals" for every model except
 * BS-RoFormer, whose summed instrument stems beat its vocal stem by ~7 dB.
 */
const PREFERRED_INSTRUMENTAL: Partial<Record<ModelType, InstrumentalMode>> = {
  bs_roformer_sw: 'stems',
};

export interface ModelInfo {
  id: ModelType;
  label: string;
  blurb: string;
  family: 'htdemucs' | 'roformer' | 'scnet';
  stems: readonly string[];
  webgpuRequired: boolean;
  license: string;
  bytes: Record<Precision, number>;
  urls: Record<Precision, string>;
  preferredInstrumental: InstrumentalMode;
}

/** Display order: lightest download first. */
const ORDER: ModelType[] = [
  'scnet_small',
  'htdemucs_6s',
  'htdemucs',
  'scnet_xl_wide_v5',
  'bs_roformer_sw',
  'melband_roformer_kim',
];

const TEXT: Record<ModelType, { label: string; blurb: string }> = {
  scnet_small: { label: 'SCNet Small', blurb: 'Smallest download, clean results. The recommended start.' },
  htdemucs_6s: { label: 'HTDemucs 6-stem', blurb: 'Fastest in our tests. Also splits guitar and piano.' },
  htdemucs: { label: 'HTDemucs', blurb: 'Fast and widely used (Meta’s Demucs v4).' },
  scnet_xl_wide_v5: { label: 'SCNet XL', blurb: 'Highest score in our tests, but very slow on a laptop GPU. Needs a GPU.' },
  bs_roformer_sw: { label: 'BS-RoFormer 6-stem', blurb: 'Top-quality instrument split. Slow, big download. Needs a GPU.' },
  melband_roformer_kim: { label: 'Mel-Band RoFormer (Kim vocals)', blurb: 'Made for singing voices. Biggest download, slow.' },
};

export const MODELS: readonly ModelInfo[] = ORDER.map((id) => {
  const cfg = MODEL_CONFIGS[id];
  const art = MODEL_ARTIFACTS[id];
  return {
    id,
    label: TEXT[id].label,
    blurb: TEXT[id].blurb,
    family: cfg.family,
    stems: cfg.sources,
    webgpuRequired: cfg.webgpuRequired === true,
    license: cfg.license,
    bytes: { fp16: art.fp16.sizeBytes, fp32: art.fp32.sizeBytes },
    urls: { fp16: art.fp16.url, fp32: art.fp32.url },
    preferredInstrumental: PREFERRED_INSTRUMENTAL[id] ?? 'subtract',
  };
});

export function resolveInstrumental(choice: InstrumentalChoice, model: ModelInfo): InstrumentalMode {
  return choice === 'auto' ? model.preferredInstrumental : choice;
}

/** Smallest download (27 MB). Shreyas's default pick, 2026-12-03. */
export const DEFAULT_MODEL: ModelType = 'scnet_small';

/**
 * Minutes to separate a 4-minute song, one pass: Shreyas's laptop (Intel Iris
 * Xe GPU, plugged in), docs/SPIKE_RESULTS.md. Only a guide until the app has
 * measured the real speed on this device.
 */
export const REFERENCE_MINUTES: Record<ModelType, number> = {
  scnet_small: 5.2,
  htdemucs_6s: 2.3,
  htdemucs: 3.3,
  scnet_xl_wide_v5: 54,
  bs_roformer_sw: 16,
  melband_roformer_kim: 11,
};

export function modelInfo(id: ModelType): ModelInfo {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`Unknown model ${id}`);
  return m;
}

export function isModelType(v: unknown): v is ModelType {
  return typeof v === 'string' && MODELS.some((m) => m.id === v);
}

/**
 * Resolve "auto" precision. fp16 halves the download and, for HTDemucs/SCNet,
 * keeps fp32 compute. RoFormer fp16 computes in fp16 and needs the WebGPU
 * `shader-f16` feature, so without it use fp32 (bigger download, stays on GPU).
 */
export function resolvePrecision(choice: PrecisionChoice, model: ModelInfo, shaderF16: boolean): Precision {
  if (choice !== 'auto') return choice;
  if (model.family === 'roformer' && !shaderF16) return 'fp32';
  return 'fp16';
}
