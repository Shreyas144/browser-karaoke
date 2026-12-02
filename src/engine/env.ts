import { MODEL_CACHE_NAME } from 'unblend';

export interface EnvInfo {
  webgpu: boolean;
  shaderF16: boolean;
  /** e.g. "intel · xe-lp" (WebGPU adapter info, may be blank for privacy). */
  adapter: string;
  /** SharedArrayBuffer available → ORT WASM can use threads. */
  isolated: boolean;
  cores: number;
  cacheStorage: boolean;
}

interface MinimalAdapter {
  features: { has(name: string): boolean };
  info?: { vendor?: string; architecture?: string; device?: string; description?: string };
}
interface MinimalGpu {
  requestAdapter(opts?: { powerPreference?: string }): Promise<MinimalAdapter | null>;
}

export async function detectEnv(): Promise<EnvInfo> {
  const gpu = (navigator as unknown as { gpu?: MinimalGpu }).gpu;
  let webgpu = false;
  let shaderF16 = false;
  let adapter = '';
  if (gpu) {
    try {
      const a = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (a) {
        webgpu = true;
        shaderF16 = a.features.has('shader-f16');
        const i = a.info ?? {};
        adapter = [i.vendor, i.architecture, i.description || i.device].filter(Boolean).join(' · ');
      }
    } catch {
      webgpu = false;
    }
  }
  return {
    webgpu,
    shaderF16,
    adapter,
    isolated: globalThis.crossOriginIsolated === true,
    cores: navigator.hardwareConcurrency || 1,
    cacheStorage: typeof caches !== 'undefined',
  };
}

/** Whether the model file at `url` is already in unblend's Cache Storage bucket. */
export async function isCached(url: string): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const c = await caches.open(MODEL_CACHE_NAME);
    return (await c.match(url)) !== undefined;
  } catch {
    return false;
  }
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (!e) return null;
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  } catch {
    return null;
  }
}

/** Ask the browser not to evict cached models under storage pressure. */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

/** Battery charging state (Chromium only). Null when unknown. Performance on laptops differs a lot on battery. */
export async function onMainsPower(): Promise<boolean | null> {
  try {
    const nav = navigator as unknown as { getBattery?: () => Promise<{ charging: boolean }> };
    if (!nav.getBattery) return null;
    return (await nav.getBattery()).charging;
  } catch {
    return null;
  }
}
