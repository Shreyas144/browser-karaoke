import { describe, expect, it } from 'vitest';
import {
  LIBRARY_MAX_BYTES,
  LIBRARY_MAX_SONGS,
  LIBRARY_TTL_MS,
  expiredIds,
  isExpired,
  pickEvictions,
  sanitizeRecord,
  songIdOfKey,
  timeLeftLabel,
  trackKey,
  trackKeyRange,
  wavBytes,
  type Limits,
  type SongRecord,
} from '../../src/lib/library';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/lib/settings';

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

function rec(id: string, ageHours: number, bytes = 10, over: Partial<SongRecord> = {}): SongRecord {
  const createdAt = NOW - ageHours * HOUR;
  return {
    id,
    name: `${id}.mp3`,
    kind: 'file',
    query: id,
    duration: 100,
    createdAt,
    expiresAt: createdAt + LIBRARY_TTL_MS,
    bytes,
    tracks: ['original', 'inst', 'vocals'],
    run: { model: 'scnet_small', precision: 'fp16', backend: 'webgpu', method: 'subtract', shifts: 1, vlevel: 0, level: 'simple', offerVocals: true, wallMs: 1, loadMs: 1, songSeconds: 100 },
    lyrics: null,
    ...over,
  };
}

const roomy: Limits = { maxSongs: LIBRARY_MAX_SONGS, maxBytes: LIBRARY_MAX_BYTES, freeBytes: Infinity };

describe('a song lives for one day', () => {
  it('expires 24 hours after it was made, not before', () => {
    const r = rec('a', 23.9);
    expect(r.expiresAt - r.createdAt).toBe(24 * HOUR);
    expect(isExpired(r, NOW)).toBe(false);
    expect(isExpired(rec('b', 24), NOW)).toBe(true);
    expect(isExpired(rec('c', 30), NOW)).toBe(true);
  });

  it('lists the expired ones', () => {
    expect(expiredIds([rec('new', 1), rec('old', 25), rec('older', 48)], NOW)).toEqual(['old', 'older']);
    expect(expiredIds([], NOW)).toEqual([]);
  });

  it('says how long is left, rounding up', () => {
    expect(timeLeftLabel(24 * HOUR)).toBe('24 h left');
    expect(timeLeftLabel(23.5 * HOUR)).toBe('23 h left');
    expect(timeLeftLabel(HOUR)).toBe('1 h left');
    expect(timeLeftLabel(59 * 60_000)).toBe('59 min left');
    expect(timeLeftLabel(30_000)).toBe('1 min left');
    expect(timeLeftLabel(0)).toBe('expired');
    expect(timeLeftLabel(-5)).toBe('expired');
  });
});

describe('where the files are kept', () => {
  it('keys a track under its song and finds the song again', () => {
    expect(trackKey('abc', 'inst')).toBe('abc/inst');
    expect(songIdOfKey('abc/inst')).toBe('abc');
    expect(songIdOfKey('nonsense')).toBe('');
  });

  it('has a key range that covers every track of one song and no other', () => {
    const [lo, hi] = trackKeyRange('abc');
    const inRange = (k: string) => k >= lo && k <= hi;
    expect(inRange(trackKey('abc', 'original'))).toBe(true);
    expect(inRange(trackKey('abc', 'vocals'))).toBe(true);
    expect(inRange(trackKey('abc', 'drums'))).toBe(true);
    expect(inRange(trackKey('abd', 'original'))).toBe(false);
    expect(inRange(trackKey('ab', 'original'))).toBe(false);
  });

  it('knows how big a 16-bit WAV is', () => {
    expect(wavBytes(44100, 2)).toBe(44 + 44100 * 4);
    expect(wavBytes(0, 1)).toBe(44);
  });
});

describe('making room', () => {
  it('removes nothing when there is room', () => {
    expect(pickEvictions([rec('a', 1), rec('b', 2)], 10, roomy, NOW)).toEqual({ evict: [], fits: true });
  });

  it('always removes expired songs', () => {
    const plan = pickEvictions([rec('fresh', 1), rec('stale', 30)], 10, roomy, NOW);
    expect(plan).toEqual({ evict: ['stale'], fits: true });
  });

  it('removes the oldest songs when there are too many', () => {
    const recs = Array.from({ length: LIBRARY_MAX_SONGS }, (_, i) => rec(`s${i}`, i + 1)); // s0 newest … s7 oldest
    expect(pickEvictions(recs, 10, roomy, NOW)).toEqual({ evict: ['s7'], fits: true });
    expect(pickEvictions(recs, 10, { ...roomy, maxSongs: 3 }, NOW).evict).toEqual(['s7', 's6', 's5', 's4', 's3', 's2']);
  });

  it('removes the oldest songs when they would take too many bytes', () => {
    const recs = [rec('new', 1, 400), rec('mid', 2, 400), rec('old', 3, 400)];
    expect(pickEvictions(recs, 500, { ...roomy, maxBytes: 1000 }, NOW)).toEqual({ evict: ['old', 'mid'], fits: true });
  });

  it('removes the oldest songs when the browser has little space left', () => {
    const recs = [rec('new', 1, 400), rec('old', 3, 400)];
    expect(pickEvictions(recs, 700, { ...roomy, freeBytes: 100 }, NOW)).toEqual({ evict: ['old', 'new'], fits: true });
    expect(pickEvictions(recs, 450, { ...roomy, freeBytes: 100 }, NOW)).toEqual({ evict: ['old'], fits: true });
  });

  it('counts the space an expired song gives back', () => {
    const plan = pickEvictions([rec('stale', 30, 900), rec('new', 1, 50)], 800, { ...roomy, freeBytes: 0, maxBytes: 1000 }, NOW);
    expect(plan).toEqual({ evict: ['stale'], fits: true });
  });

  it('says it cannot fit, and then deletes only what had expired', () => {
    const recs = [rec('stale', 30), rec('keep', 1, 400)];
    expect(pickEvictions(recs, 2000, { ...roomy, maxBytes: 1000 }, NOW)).toEqual({ evict: ['stale'], fits: false });
    expect(pickEvictions(recs, 600, { ...roomy, freeBytes: 100 }, NOW)).toEqual({ evict: ['stale'], fits: false });
  });
});

describe('reading a stored record', () => {
  it('accepts a good record unchanged', () => {
    const r = rec('a', 1, 123, { ytId: 'dQw4w9WgXcQ', kind: 'youtube', lyrics: { text: '[00:01.00]hi', tag: 'Synced · lrclib.net' } });
    expect(sanitizeRecord(JSON.parse(JSON.stringify(r)))).toEqual(r);
  });

  it('rejects what is not a song', () => {
    expect(sanitizeRecord(null)).toBeNull();
    expect(sanitizeRecord('x')).toBeNull();
    expect(sanitizeRecord({})).toBeNull();
    expect(sanitizeRecord({ ...rec('a', 1), id: '' })).toBeNull();
    expect(sanitizeRecord({ ...rec('a', 1), id: 'a/b' })).toBeNull();
    expect(sanitizeRecord({ ...rec('a', 1), kind: 'zip' })).toBeNull();
    expect(sanitizeRecord({ ...rec('a', 1), createdAt: 'yesterday' })).toBeNull();
    expect(sanitizeRecord({ ...rec('a', 1), expiresAt: NaN })).toBeNull();
  });

  it('rejects a song that lacks a main track', () => {
    expect(sanitizeRecord({ ...rec('a', 1), tracks: ['original', 'inst'] })).toBeNull();
    expect(sanitizeRecord({ ...rec('a', 1), tracks: [] })).toBeNull();
    expect(sanitizeRecord({ ...rec('a', 1), tracks: 'original' })).toBeNull();
  });

  it('keeps instrument tracks and drops bad track names', () => {
    const r = sanitizeRecord({ ...rec('a', 1), tracks: ['original', 'inst', 'vocals', 'drums', '', 'a/b', 7] });
    expect(r?.tracks).toEqual(['original', 'inst', 'vocals', 'drums']);
  });

  it('fills in a damaged run and drops empty lyrics', () => {
    const r = sanitizeRecord({ ...rec('a', 1), run: 'broken', lyrics: { text: '   ', tag: 'x' }, duration: 'long' });
    expect(r?.run).toMatchObject({ model: '', backend: 'wasm', level: 'simple', shifts: 1, offerVocals: true });
    expect(r?.lyrics).toBeNull();
    expect(r?.duration).toBe(0);
  });
});

describe('the keep-songs setting', () => {
  it('is on by default and remembered', () => {
    expect(DEFAULT_SETTINGS.keepSongs).toBe(true);
    expect(sanitizeSettings({ keepSongs: false }, () => true).keepSongs).toBe(false);
    expect(sanitizeSettings({ keepSongs: 'no' }, () => true).keepSongs).toBe(true);
    expect(sanitizeSettings(null, () => true).keepSongs).toBe(true);
  });
});
