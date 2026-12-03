import { SAMPLE_RATE } from 'unblend';

/** v1 cap: memory for a 4-stem run is ~127 MB per minute of audio (unblend README). */
export const MAX_SECONDS = 10 * 60;

export class TooLongError extends Error {
  constructor(readonly seconds: number) {
    super(`Song is ${Math.round(seconds / 60)} min long; the limit is ${MAX_SECONDS / 60} min. Trim it first.`);
  }
}

/**
 * Decode any format the browser understands (mp3, m4a/aac, flac, wav, ogg,
 * and the audio track of most mp4/webm files) to a 44.1 kHz AudioBuffer.
 * decodeAudioData resamples to the context's rate, so no extra resampling step.
 */
export async function decodeFile(file: Blob, maxSeconds = MAX_SECONDS): Promise<AudioBuffer> {
  const bytes = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(2, 1, SAMPLE_RATE);
  let buf: AudioBuffer;
  try {
    buf = await ctx.decodeAudioData(bytes);
  } catch {
    throw new Error('This file could not be decoded. Try mp3, m4a, flac, wav or ogg.');
  }
  if (buf.length === 0) throw new Error('The file decoded to 0 samples.');
  if (buf.duration > maxSeconds) throw new TooLongError(buf.duration);
  return buf;
}

/** Copy [startSec, startSec+lenSec) of a buffer into a new stereo 44.1 kHz AudioBuffer. */
export function sliceBuffer(src: AudioBuffer, startSec: number, lenSec: number): AudioBuffer {
  const start = Math.max(0, Math.min(src.length - 1, Math.floor(startSec * src.sampleRate)));
  const end = Math.min(src.length, start + Math.floor(lenSec * src.sampleRate));
  const out = new AudioBuffer({ length: Math.max(1, end - start), numberOfChannels: 2, sampleRate: src.sampleRate });
  for (let c = 0; c < 2; c++) {
    const from = src.getChannelData(Math.min(c, src.numberOfChannels - 1)).subarray(start, end);
    out.copyToChannel(from, c);
  }
  return out;
}

/** Build a stereo AudioBuffer from planar channels. */
export function toAudioBuffer(channels: readonly Float32Array[], sampleRate = SAMPLE_RATE): AudioBuffer {
  const out = new AudioBuffer({ length: Math.max(1, channels[0].length), numberOfChannels: 2, sampleRate });
  out.copyToChannel(channels[0] as Float32Array<ArrayBuffer>, 0);
  out.copyToChannel((channels[1] ?? channels[0]) as Float32Array<ArrayBuffer>, 1);
  return out;
}

/** Build a stereo AudioBuffer straight from interleaved L,R,L,R… samples (one pass, no planar copies). */
export function interleavedToBuffer(interleaved: Float32Array, sampleRate = SAMPLE_RATE): AudioBuffer {
  const n = interleaved.length >> 1;
  const out = new AudioBuffer({ length: Math.max(1, n), numberOfChannels: 2, sampleRate });
  const l = out.getChannelData(0);
  const r = out.getChannelData(1);
  for (let i = 0, j = 0; i < n; i++, j += 2) {
    l[i] = interleaved[j];
    r[i] = interleaved[j + 1];
  }
  return out;
}
