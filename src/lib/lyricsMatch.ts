/** Picking the right LRCLIB result for a song. Pure. */
import type { LrclibHit } from '../lyrics/lrclib';

/** Turn a file or video title into a lyrics search: "01 - Artist - Song (Official Video)" → "Artist Song". */
export function cleanSearchText(title: string): string {
  return title
    .replace(/[([{][^)\]}]*(official|video|audio|lyrics?|lyrical|hd|hq|4k|remaster(ed)?|visuali[sz]er|mv)[^)\]}]*[)\]}]/gi, '')
    .replace(/\|.*$/, '') // "Song | Official Video | Label"
    .replace(/^\s*\d{1,3}\s*[-._)]\s*/, '')
    .replace(/_+/g, ' ')
    .replace(/\s+-\s+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface LyricsPick {
  hit: LrclibHit;
  synced: boolean;
}

/**
 * Best hit for a song of `songSeconds`: its length must be within `tolerance`
 * seconds (a different recording has different timing), synced beats plain,
 * and a closer length beats a farther one. Null when nothing fits.
 */
export function pickBestHit(hits: readonly LrclibHit[], songSeconds: number, tolerance = 10): LyricsPick | null {
  const ok = hits.filter((h) => !h.instrumental && Math.abs(h.duration - songSeconds) <= tolerance);
  const rank = (a: LrclibHit, b: LrclibHit) => Math.abs(a.duration - songSeconds) - Math.abs(b.duration - songSeconds);
  const synced = ok.filter((h) => h.syncedLyrics).sort(rank);
  if (synced.length > 0) return { hit: synced[0], synced: true };
  const plain = ok.filter((h) => h.plainLyrics).sort(rank);
  return plain.length > 0 ? { hit: plain[0], synced: false } : null;
}
