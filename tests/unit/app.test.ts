import { describe, expect, it } from 'vitest';
import { crc32, zipBlob } from '../../src/lib/zip';
import { looksLikeUrl, ytId } from '../../src/lib/youtube';
import { gainsFor, instrumentList, isMainTrack, splitsInstruments, trackTitle } from '../../src/lib/tracks';
import { DEFAULT_SETTINGS, isCustom, resetSettings, sanitizeSettings } from '../../src/lib/settings';
import { cleanSearchText, pickBestHit } from '../../src/lib/lyricsMatch';
import type { LrclibHit } from '../../src/lyrics/lrclib';
import { approxMinutes, formatLeft, safeFileName, speedText } from '../../src/lib/format';

/** Read a stored-method ZIP back, independently of the writer. */
async function readZip(blob: Blob): Promise<{ name: string; data: Uint8Array; crc: number; flags: number }[]> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const v = new DataView(buf.buffer);
  const eocd = buf.length - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true); // central directory offset
  const out = [];
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const flags = v.getUint16(p + 8, true);
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const lho = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    expect(v.getUint32(lho, true)).toBe(0x04034b50);
    const lhName = v.getUint16(lho + 26, true);
    const start = lho + 30 + lhName;
    out.push({ name, data: buf.slice(start, start + size), crc, flags });
    p += 46 + nameLen;
  }
  return out;
}

describe('zip', () => {
  it('computes the standard CRC-32 check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it('round-trips files, names (UTF-8) and checksums', async () => {
    const a = new Uint8Array([1, 2, 3, 4, 5]);
    const b = new TextEncoder().encode('hello wörld');
    const blob = zipBlob([
      { name: 'Song (drums).wav', data: a },
      { name: 'ünï/bass.wav', data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer },
    ]);
    expect(blob.type).toBe('application/zip');
    const files = await readZip(blob);
    expect(files.map((f) => f.name)).toEqual(['Song (drums).wav', 'ünï/bass.wav']);
    expect([...files[0].data]).toEqual([1, 2, 3, 4, 5]);
    expect(new TextDecoder().decode(files[1].data)).toBe('hello wörld');
    expect(files[0].crc).toBe(crc32(a));
    expect(files[0].flags & 0x0800).toBe(0x0800); // UTF-8 names flag
  });

  it('rejects an empty archive', () => {
    expect(() => zipBlob([])).toThrow();
  });
});

describe('youtube links', () => {
  const id = 'dQw4w9WgXcQ';
  it.each([
    `https://www.youtube.com/watch?v=${id}`,
    `https://youtube.com/watch?v=${id}&t=42s&list=PL123`,
    `youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}?si=abc`,
    `youtu.be/${id}`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://music.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/embed/${id}`,
    `  https://youtu.be/${id}  `,
  ])('finds the id in %s', (u) => {
    expect(ytId(u)).toBe(id);
  });

  it.each(['', 'hello', 'https://example.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=short', 'https://www.youtube.com/', 'javascript:alert(1)'])(
    'rejects %j',
    (u) => {
      expect(ytId(u)).toBeNull();
    },
  );

  it('tells links from plain text', () => {
    expect(looksLikeUrl('https://example.com/x')).toBe(true);
    expect(looksLikeUrl('www.example.com')).toBe(true);
    expect(looksLikeUrl('example.com/song.mp3')).toBe(true);
    expect(looksLikeUrl('hello there')).toBe(false);
  });
});

describe('track gains', () => {
  const ctx = { karaokeVocals: 0.2, mixVocals: 0.6 };
  it('routes each main track', () => {
    expect(gainsFor('original', ctx)).toEqual({ original: 1 });
    expect(gainsFor('karaoke', ctx)).toEqual({ inst: 1, vocals: 0.2 });
    expect(gainsFor('vocals', ctx)).toEqual({ vocals: 1 });
    expect(gainsFor('mix', ctx)).toEqual({ inst: 1, vocals: 0.6 });
  });
  it('solos a single instrument stem', () => {
    expect(gainsFor('guitar', ctx)).toEqual({ guitar: 1 });
  });
  it('lists instruments in a friendly order, without vocals', () => {
    expect(instrumentList(['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'])).toEqual(['drums', 'bass', 'guitar', 'piano', 'other']);
    expect(instrumentList(['drums', 'bass', 'other', 'vocals'])).toEqual(['drums', 'bass', 'other']);
    expect(splitsInstruments(['vocals', 'other'])).toBe(false);
    expect(splitsInstruments(['drums', 'bass', 'other', 'vocals'])).toBe(true);
  });
  it('names tracks', () => {
    expect(isMainTrack('mix')).toBe(true);
    expect(isMainTrack('drums')).toBe(false);
    expect(trackTitle('karaoke', 0)).toBe('Karaoke: vocals removed');
    expect(trackTitle('karaoke', 20)).toBe('Karaoke: vocals at 20%');
    expect(trackTitle('piano', 0)).toBe('Piano only');
  });
});

describe('settings', () => {
  const isModel = (m: unknown) => m === 'scnet_small' || m === 'htdemucs' || m === 'htdemucs_6s';
  it('falls back to defaults for missing or junk data', () => {
    expect(sanitizeSettings(null, isModel)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('x', isModel)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ model: 'nope', shifts: 3, level: 'god', vlevel: 'a', stems: 1 }, isModel)).toEqual(DEFAULT_SETTINGS);
  });
  it('keeps valid values and snaps the vocal level to steps of 5', () => {
    const s = sanitizeSettings({ model: 'htdemucs_6s', shifts: 4, level: 'pro', vlevel: 33, lyrics: 'off', backend: 'wasm' }, isModel);
    expect(s).toMatchObject({ model: 'htdemucs_6s', shifts: 4, level: 'pro', vlevel: 35, lyrics: 'off', backend: 'wasm' });
    expect(sanitizeSettings({ vlevel: 500 }, isModel).vlevel).toBe(100);
    expect(sanitizeSettings({ vlevel: -4 }, isModel).vlevel).toBe(0);
  });
  it('detects settings Simple mode cannot show', () => {
    expect(isCustom(DEFAULT_SETTINGS as never)).toBe(false);
    expect(isCustom({ ...DEFAULT_SETTINGS, model: 'htdemucs' })).toBe(false);
    expect(isCustom({ ...DEFAULT_SETTINGS, model: 'htdemucs_6s' })).toBe(true);
    expect(isCustom({ ...DEFAULT_SETTINGS, shifts: 4 })).toBe(true);
    expect(isCustom({ ...DEFAULT_SETTINGS, vlevel: 15 })).toBe(true);
    expect(isCustom({ ...DEFAULT_SETTINGS, stems: true })).toBe(true);
    expect(isCustom({ ...DEFAULT_SETTINGS, vocals: false, lyrics: 'off' })).toBe(false); // plain on/off switches exist in Simple
  });
  it('reset keeps only the level', () => {
    expect(resetSettings({ ...DEFAULT_SETTINGS, level: 'pro', model: 'htdemucs', vlevel: 50 })).toEqual({ ...DEFAULT_SETTINGS, level: 'pro' });
  });
});

describe('lyrics matching', () => {
  const hit = (over: Partial<LrclibHit>): LrclibHit => ({
    id: 1,
    trackName: 'T',
    artistName: 'A',
    albumName: '',
    duration: 200,
    instrumental: false,
    plainLyrics: 'plain',
    syncedLyrics: '[00:01.00]x',
    ...over,
  });

  it('cleans titles for search', () => {
    expect(cleanSearchText('Artist - Song (Official Video)')).toBe('Artist Song');
    expect(cleanSearchText('Song Name | Official Audio | Label')).toBe('Song Name');
    expect(cleanSearchText('05_my_song [Lyrics]')).toBe('my song');
  });

  it('prefers synced hits whose length matches the song', () => {
    const a = hit({ id: 1, duration: 230 }); // wrong length
    const b = hit({ id: 2, duration: 203 });
    const c = hit({ id: 3, duration: 201, syncedLyrics: null }); // plain only
    expect(pickBestHit([a, b, c], 200)).toEqual({ hit: b, synced: true });
  });

  it('falls back to plain lyrics, and to nothing', () => {
    const plain = hit({ id: 4, duration: 198, syncedLyrics: null });
    expect(pickBestHit([plain], 200)).toEqual({ hit: plain, synced: false });
    expect(pickBestHit([hit({ duration: 300 })], 200)).toBeNull();
    expect(pickBestHit([hit({ instrumental: true })], 200)).toBeNull();
    expect(pickBestHit([], 200)).toBeNull();
  });
});

describe('wording helpers', () => {
  it('rounds minutes into a promise a person can read', () => {
    expect(approxMinutes(0.4)).toBe('under a minute');
    expect(approxMinutes(2.3)).toBe('about 2 min');
    expect(approxMinutes(5.2)).toBe('about 5 min');
    expect(approxMinutes(16)).toBe('about 16 min');
    expect(approxMinutes(54)).toBe('about an hour');
    expect(approxMinutes(150)).toBe('about 3 hours');
    expect(approxMinutes(NaN)).toBe('a few minutes');
  });

  it('says how long is left', () => {
    expect(formatLeft(30_000)).toBe('about 30 s left');
    expect(formatLeft(100)).toBe('about 1 s left');
    expect(formatLeft(60_000)).toBe('about 1 min left');
    expect(formatLeft(125_000)).toBe('about 3 min left');
    expect(formatLeft(-1)).toBe('');
  });

  it('makes names safe for files', () => {
    expect(safeFileName('Artist: Song? <live> | HD')).toBe('Artist Song live HD');
    expect(safeFileName('a/b\\c')).toBe('a b c');
    expect(safeFileName('  ..  ')).toBe('song');
    expect(safeFileName('x'.repeat(300))).toHaveLength(120);
  });

  it('describes speed', () => {
    expect(speedText(2)).toBe('2.0× faster than playback');
    expect(speedText(0.5)).toBe('takes 2.0× the song’s length');
    expect(speedText(0)).toBe('—');
  });
});
