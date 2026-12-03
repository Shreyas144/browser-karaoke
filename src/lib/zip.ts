/**
 * Minimal ZIP writer (method 0 = stored, no compression; WAV barely compresses).
 * Output is a Blob assembled from parts, so large audio is not copied into one
 * big buffer. No ZIP64: each file and the archive must stay under 4 GiB.
 */

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (IEEE 802.3), as used by ZIP and PNG. */
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipFile {
  /** Path inside the archive. Use forward slashes; UTF-8 is fine. */
  name: string;
  data: Uint8Array | ArrayBuffer;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const LIMIT = 0xffffffff;

export function zipBlob(files: readonly ZipFile[], now: Date = new Date()): Blob {
  if (files.length === 0) throw new Error('zipBlob: no files');
  if (files.length > 0xffff) throw new Error('zipBlob: too many files');
  const enc = new TextEncoder();
  const { time, date } = dosDateTime(now);
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data);
    const name = enc.encode(f.name);
    if (data.length > LIMIT || offset > LIMIT) throw new Error('zipBlob: archive too large (no ZIP64 support)');
    const crc = crc32(data);

    const lh = new DataView(new ArrayBuffer(30 + name.length));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true); // version needed
    lh.setUint16(6, 0x0800, true); // flags: UTF-8 names
    lh.setUint16(8, 0, true); // method: stored
    lh.setUint16(10, time, true);
    lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true);
    lh.setUint16(28, 0, true); // extra length
    new Uint8Array(lh.buffer).set(name, 30);
    parts.push(lh.buffer, data as Uint8Array<ArrayBuffer>);

    const ch = new DataView(new ArrayBuffer(46 + name.length));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true); // version made by
    ch.setUint16(6, 20, true); // version needed
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, time, true);
    ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true);
    // 30 extra len, 32 comment len, 34 disk, 36 internal attrs, 38 external attrs stay 0
    ch.setUint32(42, offset, true);
    new Uint8Array(ch.buffer).set(name, 46);
    central.push(new Uint8Array(ch.buffer));

    offset += lh.byteLength + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  if (offset + cdSize > LIMIT) throw new Error('zipBlob: archive too large (no ZIP64 support)');
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  parts.push(...(central as Uint8Array<ArrayBuffer>[]), end.buffer);
  return new Blob(parts, { type: 'application/zip' });
}
