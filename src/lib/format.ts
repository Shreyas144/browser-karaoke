/** Formatting and progress maths. */

/** Decimal units (1 MB = 1,000,000 B), matching how Hugging Face lists file sizes. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '?';
  if (n < 1e3) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(0)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}

/** 0:07, 3:25, 1:02:03 */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

/** Human duration for elapsed/ETA: "42 s", "3 min 05 s", "1 h 02 min". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

/**
 * Remaining time from elapsed time and completed fraction. Null until there
 * is enough signal (fraction > 0) or when already done.
 */
export function estimateRemainingMs(elapsedMs: number, fraction: number): number | null {
  if (!(fraction > 0) || fraction >= 1 || !(elapsedMs > 0)) return null;
  return (elapsedMs / fraction) * (1 - fraction);
}

/**
 * Real-time factor: seconds of audio processed per second of wall time.
 * 2 = twice as fast as playback; 0.5 = half speed.
 */
export function realtimeFactor(audioSeconds: number, wallMs: number): number {
  if (!(wallMs > 0)) return 0;
  return audioSeconds / (wallMs / 1000);
}

/** Turn a song file name into a lyrics search query: "01 - Artist - Song (Official Video).mp3" → "Artist Song". */
export function guessQueryFromFileName(name: string): string {
  return name
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[([{][^)\]}]*(official|video|audio|lyrics?|hd|hq|4k|remaster(ed)?|visuali[sz]er|mv)[^)\]}]*[)\]}]/gi, '')
    .replace(/^\s*\d{1,3}\s*[-._)]\s*/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+-\s+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Song.mp3" → "Song" (for export file names). */
export function baseName(name: string): string {
  const b = name.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  return b === '' ? 'song' : b;
}
