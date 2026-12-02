/**
 * LRCLIB (https://lrclib.net) — free, open synced-lyrics database.
 * CORS verified 2026-12-02: `access-control-allow-origin: *`, and the
 * `Lrclib-Client` header is allowed in preflight. Only called when the user
 * presses Search; only the search text is sent.
 */
export interface LrclibHit {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

const API = 'https://lrclib.net/api/search';
const CLIENT = 'browser-karaoke (open source, personal use)';

export async function searchLrclib(query: string, signal?: AbortSignal): Promise<LrclibHit[]> {
  const q = query.trim();
  if (q === '') return [];
  const res = await fetch(`${API}?q=${encodeURIComponent(q)}`, {
    headers: { 'Lrclib-Client': CLIENT },
    signal,
  });
  if (!res.ok) throw new Error(`LRCLIB search failed (HTTP ${res.status})`);
  const data: unknown = await res.json();
  if (!Array.isArray(data)) return [];
  return data.filter(isHit);
}

function isHit(x: unknown): x is LrclibHit {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.id === 'number' && typeof o.trackName === 'string' && typeof o.artistName === 'string';
}

/** Sort hits: synced first, then closest duration to the song. */
export function rankHits(hits: readonly LrclibHit[], songSeconds: number | null): LrclibHit[] {
  return [...hits].sort((a, b) => {
    const sa = a.syncedLyrics ? 0 : 1;
    const sb = b.syncedLyrics ? 0 : 1;
    if (sa !== sb) return sa - sb;
    if (songSeconds === null) return 0;
    return Math.abs(a.duration - songSeconds) - Math.abs(b.duration - songSeconds);
  });
}
