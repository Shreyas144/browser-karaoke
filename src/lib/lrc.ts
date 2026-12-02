/** LRC (synced lyrics) parsing, lookup and writing. */

export interface LrcLine {
  /** Seconds from song start, as written in the file (before any offset). */
  time: number;
  text: string;
}

export interface Lrc {
  lines: LrcLine[];
  meta: Record<string, string>;
  /**
   * The file's [offset:±ms] tag in ms. Per the LRC convention a positive
   * offset shows lyrics earlier.
   */
  offsetMs: number;
}

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const META = /^\[([a-zA-Z#]+):(.*)\]\s*$/;
const WORD_STAMP = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

function stampToSeconds(min: string, sec: string, frac: string | undefined): number {
  let f = 0;
  if (frac !== undefined) f = Number(frac) / 10 ** frac.length;
  return Number(min) * 60 + Number(sec) + f;
}

/** Parse LRC text. Lines without a timestamp (other than metadata tags) are ignored. */
export function parseLrc(text: string): Lrc {
  const lines: LrcLine[] = [];
  const meta: Record<string, string> = {};
  let offsetMs = 0;
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    const stamps: number[] = [];
    STAMP.lastIndex = 0;
    let m: RegExpExecArray | null;
    let end = 0;
    // Timestamps must be a prefix run: "[00:12.00][00:40.00]text".
    while ((m = STAMP.exec(line)) !== null && m.index === end) {
      stamps.push(stampToSeconds(m[1], m[2], m[3]));
      end = STAMP.lastIndex;
    }
    if (stamps.length === 0) {
      const mm = META.exec(line);
      if (mm) {
        const key = mm[1].toLowerCase();
        const val = mm[2].trim();
        meta[key] = val;
        if (key === 'offset') {
          const n = Number(val);
          if (Number.isFinite(n)) offsetMs = n;
        }
      }
      continue;
    }
    const lyric = line.slice(end).replace(WORD_STAMP, '').replace(/\s+/g, ' ').trim();
    for (const t of stamps) lines.push({ time: t, text: lyric });
  }
  lines.sort((a, b) => a.time - b.time);
  return { lines, meta, offsetMs };
}

/** True when the text contains at least one timestamped LRC line. */
export function looksLikeLrc(text: string): boolean {
  return /^\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/m.test(text);
}

/**
 * Index of the line that is active at `t` seconds (the last line whose time
 * is ≤ t), or -1 before the first line. `lines` must be sorted by time.
 */
export function activeLineIndex(lines: readonly LrcLine[], t: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** Format seconds as an LRC stamp body, e.g. 75.5 → "01:15.50". */
export function formatStamp(t: number): string {
  const cs = Math.max(0, Math.round(t * 100));
  const min = Math.floor(cs / 6000);
  const sec = Math.floor((cs % 6000) / 100);
  const frac = cs % 100;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(frac).padStart(2, '0')}`;
}

/** Serialise lines (and optional metadata) to LRC text. */
export function toLrc(lines: readonly LrcLine[], meta: Record<string, string> = {}): string {
  const head = Object.entries(meta)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `[${k}:${v}]`);
  const body = [...lines].sort((a, b) => a.time - b.time).map((l) => `[${formatStamp(l.time)}]${l.text}`);
  return [...head, ...body].join('\n') + '\n';
}

/** Split pasted plain lyrics into singable lines (drops blank lines and [Chorus]-style headers). */
export function plainToLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^\[[^\]]*\]$/.test(l));
}
