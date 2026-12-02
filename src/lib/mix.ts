/** Pure helpers for turning separated stems into karaoke tracks. */

export type Stereo = [Float32Array, Float32Array];

/** Interleaved L,R,L,R… → planar [L, R]. */
export function deinterleave(interleaved: Float32Array): Stereo {
  const n = interleaved.length >> 1;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 2) {
    l[i] = interleaved[j];
    r[i] = interleaved[j + 1];
  }
  return [l, r];
}

/**
 * Split separation output into instrumental (every stem except the vocal one,
 * summed) and vocals. Throws if the vocal stem is missing.
 */
export function splitKaraoke(
  stems: Record<string, Float32Array>,
  vocalStem = 'vocals',
): { instrumental: Stereo; vocals: Stereo; instrumentalStems: string[] } {
  const vocal = stems[vocalStem];
  if (!vocal) throw new Error(`splitKaraoke: no '${vocalStem}' stem (got ${Object.keys(stems).join(', ')})`);
  const others = Object.keys(stems).filter((k) => k !== vocalStem);
  if (others.length === 0) throw new Error('splitKaraoke: no non-vocal stems');
  const n = vocal.length >> 1;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (const name of others) {
    const s = stems[name];
    if (s.length !== vocal.length) throw new Error(`splitKaraoke: stem '${name}' has a different length`);
    for (let i = 0, j = 0; i < n; i++, j += 2) {
      l[i] += s[j];
      r[i] += s[j + 1];
    }
  }
  return { instrumental: [l, r], vocals: deinterleave(vocal), instrumentalStems: others };
}

/**
 * How the karaoke (instrumental) track is built:
 * - 'subtract': original mix − vocal stem. Keeps every sound the model did not
 *   call "vocals", so nothing musical goes missing; vocal leftovers are whatever
 *   the vocal stem missed.
 * - 'stems': sum of the model's non-vocal stems. Can be cleaner, but sounds the
 *   model failed to put in any stem are lost.
 */
export type InstrumentalMode = 'subtract' | 'stems';

/** mix − vocals, per channel. `mix` may be mono (one channel) and is then used for both sides. */
export function subtractVocals(mix: readonly Float32Array[], vocals: Stereo): Stereo {
  const out: Stereo = [new Float32Array(vocals[0].length), new Float32Array(vocals[1].length)];
  for (let c = 0; c < 2; c++) {
    const m = mix[Math.min(c, mix.length - 1)];
    const v = vocals[c];
    const o = out[c];
    const n = Math.min(m.length, v.length);
    for (let i = 0; i < n; i++) o[i] = m[i] - v[i];
  }
  return out;
}

/** Build the karaoke pair from separation output in the chosen mode. */
export function buildKaraoke(
  stems: Record<string, Float32Array>,
  mix: readonly Float32Array[],
  mode: InstrumentalMode,
): { instrumental: Stereo; vocals: Stereo } {
  const k = splitKaraoke(stems);
  return mode === 'subtract' ? { instrumental: subtractVocals(mix, k.vocals), vocals: k.vocals } : k;
}

/** instrumental + vocalGain × vocals, per channel (no clamping; the WAV encoder clamps). */
export function mixWithVocals(inst: Stereo, vocals: Stereo, vocalGain: number): Stereo {
  const out: Stereo = [new Float32Array(inst[0].length), new Float32Array(inst[1].length)];
  for (let c = 0; c < 2; c++) {
    const a = inst[c];
    const b = vocals[c];
    const o = out[c];
    for (let i = 0; i < a.length; i++) o[i] = a[i] + vocalGain * b[i];
  }
  return out;
}

/** Largest absolute sample across channels. */
export function peak(channels: readonly Float32Array[]): number {
  let p = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > p) p = a;
    }
  }
  return p;
}

/** Root-mean-square level across channels. */
export function rms(channels: readonly Float32Array[]): number {
  let sum = 0;
  let n = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
    n += ch.length;
  }
  return n === 0 ? 0 : Math.sqrt(sum / n);
}

/**
 * Signal-to-noise ratio of an estimate against a reference, in dB:
 * 10·log10(Σref² / Σ(ref−est)²). Compares the common length. Higher is better.
 */
export function snrDb(ref: readonly Float32Array[], est: readonly Float32Array[]): number {
  let sig = 0;
  let err = 0;
  for (let c = 0; c < Math.min(ref.length, est.length); c++) {
    const a = ref[c];
    const b = est[c];
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      sig += a[i] * a[i];
      const d = a[i] - b[i];
      err += d * d;
    }
  }
  if (err === 0) return Infinity;
  if (sig === 0) return -Infinity;
  return 10 * Math.log10(sig / err);
}
