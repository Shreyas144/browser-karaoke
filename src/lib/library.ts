/**
 * The one-day library of finished songs: the pure rules (shape, expiry, how much to keep, labels).
 * Pure (no browser or unblend imports) so it is unit-tested. Storage itself is src/library/store.ts.
 */

/** A finished song is deleted this long after it was made. */
export const LIBRARY_TTL_MS = 24 * 60 * 60 * 1000;
/** At most this many songs are kept; saving another removes the oldest. */
export const LIBRARY_MAX_SONGS = 8;
/** Upper bound on what the library may hold (16-bit WAV, about 10 MB per minute per track). */
export const LIBRARY_MAX_BYTES = 2_000_000_000;

export type SongKind = 'file' | 'video' | 'youtube';

/** The settings and facts of the run that made a song (what the Done page describes). */
export interface SavedRun {
  model: string;
  precision: string;
  backend: 'webgpu' | 'wasm';
  method: string;
  shifts: number;
  vlevel: number;
  level: 'simple' | 'pro';
  offerVocals: boolean;
  wallMs: number;
  loadMs: number;
  songSeconds: number;
}

export interface SavedLyrics {
  text: string;
  tag: string;
}

/** What is stored about one song (its audio is stored beside it, one WAV per track). */
export interface SongRecord {
  id: string;
  name: string;
  kind: SongKind;
  ytId?: string;
  /** Text used to look the lyrics up. */
  query: string;
  /** Seconds. */
  duration: number;
  /** Milliseconds since 1970. */
  createdAt: number;
  expiresAt: number;
  /** Size of all the track files. */
  bytes: number;
  /** Track names in play order: original, inst, vocals, then any instruments. */
  tracks: string[];
  run: SavedRun;
  lyrics: SavedLyrics | null;
}

export const isExpired = (rec: Pick<SongRecord, 'expiresAt'>, now: number): boolean => now >= rec.expiresAt;

export function expiredIds(recs: readonly Pick<SongRecord, 'id' | 'expiresAt'>[], now: number): string[] {
  return recs.filter((r) => isExpired(r, now)).map((r) => r.id);
}

/** "23 h left", "42 min left". Rounds the remaining time up so it never says 0 while there is time. */
export function timeLeftLabel(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes <= 0) return 'expired';
  if (minutes < 60) return `${minutes} min left`;
  return `${Math.floor(minutes / 60)} h left`;
}

/** Key of one track's file in the blob store. Ids never contain "/". */
export const trackKey = (id: string, track: string): string => `${id}/${track}`;
/** Key range holding every track of a song. */
export const trackKeyRange = (id: string): [string, string] => [`${id}/`, `${id}/￿`];
/** The song id a track key belongs to. */
export const songIdOfKey = (key: string): string => key.slice(0, Math.max(0, key.indexOf('/')));

/** Bytes of a 16-bit PCM WAV with this many frames. */
export const wavBytes = (frames: number, channels: number): number => 44 + frames * channels * 2;

export interface Limits {
  maxSongs: number;
  maxBytes: number;
  /** Room the browser says is left for this site. Infinity when it cannot say. */
  freeBytes: number;
}

export interface EvictionPlan {
  /** Songs to delete before saving. */
  evict: string[];
  /** The new song can be saved after that. */
  fits: boolean;
}

/**
 * Which songs must go to make room for one of `incoming` bytes: expired ones always, then the
 * oldest until the count, the size and the browser's free space allow it. If it cannot fit even
 * in an empty library, only the expired ones are removed.
 */
export function pickEvictions(recs: readonly SongRecord[], incoming: number, limits: Limits, now: number): EvictionPlan {
  const expired = expiredIds(recs, now);
  const alive = recs.filter((r) => !isExpired(r, now)).sort((a, b) => a.createdAt - b.createdAt);
  const freed = (list: readonly SongRecord[]) => list.reduce((n, r) => n + r.bytes, 0);
  const expiredBytes = freed(recs.filter((r) => isExpired(r, now)));

  const fitsAfter = (kept: readonly SongRecord[], removedBytes: number): boolean =>
    kept.length + 1 <= limits.maxSongs && freed(kept) + incoming <= limits.maxBytes && incoming <= limits.freeBytes + removedBytes;

  let kept = alive;
  let removed = expiredBytes;
  const evict = [...expired];
  while (!fitsAfter(kept, removed) && kept.length > 0) {
    const [oldest, ...rest] = kept;
    evict.push(oldest.id);
    removed += oldest.bytes;
    kept = rest;
  }
  if (!fitsAfter(kept, removed)) return { evict: expired, fits: false };
  return { evict, fits: true };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);

/** Turn whatever the database returned into a valid record, or null when it is unusable. */
export function sanitizeRecord(raw: unknown): SongRecord | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id);
  const kind = raw.kind === 'file' || raw.kind === 'video' || raw.kind === 'youtube' ? raw.kind : null;
  const createdAt = num(raw.createdAt, NaN);
  const expiresAt = num(raw.expiresAt, NaN);
  if (!id || id.includes('/') || !kind || Number.isNaN(createdAt) || Number.isNaN(expiresAt)) return null;
  const tracks = Array.isArray(raw.tracks) ? raw.tracks.filter((t): t is string => typeof t === 'string' && t !== '' && !t.includes('/')) : [];
  if (!tracks.includes('original') || !tracks.includes('inst') || !tracks.includes('vocals')) return null;
  const r = isObj(raw.run) ? raw.run : {};
  const ly = isObj(raw.lyrics) && typeof raw.lyrics.text === 'string' && raw.lyrics.text.trim() !== '' ? { text: raw.lyrics.text, tag: str(raw.lyrics.tag) } : null;
  const rec: SongRecord = {
    id,
    name: str(raw.name, 'Song'),
    kind,
    query: str(raw.query),
    duration: num(raw.duration),
    createdAt,
    expiresAt,
    bytes: num(raw.bytes),
    tracks,
    run: {
      model: str(r.model),
      precision: str(r.precision, 'fp32'),
      backend: r.backend === 'webgpu' ? 'webgpu' : 'wasm',
      method: str(r.method, 'subtract'),
      shifts: num(r.shifts, 1),
      vlevel: num(r.vlevel),
      level: r.level === 'pro' ? 'pro' : 'simple',
      offerVocals: r.offerVocals !== false,
      wallMs: num(r.wallMs),
      loadMs: num(r.loadMs),
      songSeconds: num(r.songSeconds, num(raw.duration)),
    },
    lyrics: ly,
  };
  if (typeof raw.ytId === 'string' && raw.ytId) rec.ytId = raw.ytId;
  return rec;
}
