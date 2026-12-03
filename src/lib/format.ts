/** Formatting and progress maths. */
import { cleanSearchText } from './lyricsMatch';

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
  return cleanSearchText(name.replace(/\.[a-z0-9]{2,5}$/i, ''));
}

/** "Song.mp3" → "Song" (for export file names). */
export function baseName(name: string): string {
  const b = name.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  return b === '' ? 'song' : b;
}

/** Rough duration for a promise to the user: 4.8 → "about 5 min", 20 → "about 20 min", 54 → "about an hour". */
export function approxMinutes(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return 'a few minutes';
  if (minutes < 1) return 'under a minute';
  if (minutes >= 100) return `about ${Math.round(minutes / 60)} hours`;
  if (minutes >= 45) return 'about an hour';
  return `about ${Math.round(minutes)} min`;
}

/** "about 3 min left", "about 40 s left". */
export function formatLeft(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms > 59_500) return `about ${Math.ceil(ms / 60_000)} min left`;
  return `about ${Math.max(1, Math.ceil(ms / 1000))} s left`;
}

/** Make a string safe as a file name on Windows, macOS and Linux. */
export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  return (cleaned === '' ? 'song' : cleaned).slice(0, 120);
}

/** rtf = seconds of audio per second of work. ≥1: faster than playback; <1: takes longer than the song. */
export function speedText(rtf: number): string {
  if (!(rtf > 0)) return '—';
  return rtf >= 1 ? `${rtf.toFixed(1)}× faster than playback` : `takes ${(1 / rtf).toFixed(1)}× the song’s length`;
}