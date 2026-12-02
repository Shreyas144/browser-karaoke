/** Minimal WAV (RIFF) encode/decode. Encoder: 16-bit PCM. Decoder: PCM 16/24/32 and float32. */

/** Encode planar channels as 16-bit PCM WAV. Samples are clamped to [-1, 1]. */
export function encodeWav16(channels: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  const numCh = channels.length;
  if (numCh === 0) throw new Error('encodeWav16: no channels');
  const len = channels[0].length;
  for (const ch of channels) {
    if (ch.length !== len) throw new Error('encodeWav16: channels differ in length');
  }
  const blockAlign = numCh * 2;
  const dataBytes = len * blockAlign;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  writeAscii(v, 0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  writeAscii(v, 8, 'WAVE');
  writeAscii(v, 12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, numCh, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * blockAlign, true);
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, 16, true);
  writeAscii(v, 36, 'data');
  v.setUint32(40, dataBytes, true);

  const out = new Int16Array(buf, 44, len * numCh);
  let o = 0;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < numCh; c++) {
      let s = channels[c][i];
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      else if (Number.isNaN(s)) s = 0;
      out[o++] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
  }
  return buf;
}

export interface DecodedWav {
  sampleRate: number;
  channels: Float32Array[];
}

/** Decode a WAV file (PCM 16/24/32-bit int, or 32-bit float). */
export function decodeWav(buf: ArrayBuffer): DecodedWav {
  const v = new DataView(buf);
  if (readAscii(v, 0, 4) !== 'RIFF' || readAscii(v, 8, 4) !== 'WAVE') {
    throw new Error('decodeWav: not a RIFF/WAVE file');
  }
  let pos = 12;
  let format = 0;
  let numCh = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataOff = -1;
  let dataLen = 0;
  while (pos + 8 <= v.byteLength) {
    const id = readAscii(v, pos, 4);
    const size = v.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === 'fmt ') {
      format = v.getUint16(body, true);
      numCh = v.getUint16(body + 2, true);
      sampleRate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26) format = v.getUint16(body + 24, true); // WAVE_FORMAT_EXTENSIBLE
    } else if (id === 'data') {
      dataOff = body;
      dataLen = Math.min(size, v.byteLength - body);
      break;
    }
    pos = body + size + (size & 1);
  }
  if (dataOff < 0 || numCh === 0) throw new Error('decodeWav: missing fmt or data chunk');
  const bytesPer = bits / 8;
  const frames = Math.floor(dataLen / (bytesPer * numCh));
  const channels = Array.from({ length: numCh }, () => new Float32Array(frames));
  let p = dataOff;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numCh; c++) {
      let s: number;
      if (format === 3 && bits === 32) s = v.getFloat32(p, true);
      else if (format === 1 && bits === 16) s = v.getInt16(p, true) / 0x8000;
      else if (format === 1 && bits === 24) {
        const b = v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16);
        s = b / 0x800000;
      } else if (format === 1 && bits === 32) s = v.getInt32(p, true) / 0x80000000;
      else throw new Error(`decodeWav: unsupported format ${format}/${bits}-bit`);
      channels[c][i] = s;
      p += bytesPer;
    }
  }
  return { sampleRate, channels };
}

function writeAscii(v: DataView, off: number, s: string): void {
  for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
}

function readAscii(v: DataView, off: number, n: number): string {
  let s = '';
  for (let i = 0; i < n && off + i < v.byteLength; i++) s += String.fromCharCode(v.getUint8(off + i));
  return s;
}
