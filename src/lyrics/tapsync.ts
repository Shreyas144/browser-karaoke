import type { LrcLine } from '../lib/lrc';

/**
 * Tap-to-sync: the user plays the song and taps once at the start of each
 * lyric line; each tap stamps the next unstamped line with the current time.
 * Pure state machine so it can be unit-tested without audio.
 */
export class TapSync {
  private readonly texts: string[];
  private readonly times: number[] = [];

  constructor(lines: readonly string[]) {
    if (lines.length === 0) throw new Error('TapSync: no lyric lines');
    this.texts = [...lines];
  }

  get total(): number {
    return this.texts.length;
  }

  /** Number of lines already stamped. */
  get stamped(): number {
    return this.times.length;
  }

  get done(): boolean {
    return this.times.length === this.texts.length;
  }

  /** Text of the next line to tap, or null when done. */
  get nextText(): string | null {
    return this.done ? null : this.texts[this.times.length];
  }

  /**
   * Stamp the next line at time `t`. A tap earlier than the previous stamp is
   * clamped to it so the result stays sorted. Returns false when done.
   */
  tap(t: number): boolean {
    if (this.done) return false;
    const prev = this.times.length > 0 ? this.times[this.times.length - 1] : 0;
    this.times.push(Math.max(prev, Math.max(0, t)));
    return true;
  }

  /** Remove the last stamp (e.g. a mistimed tap). Returns the time it had, or null. */
  undo(): number | null {
    return this.times.length > 0 ? (this.times.pop() as number) : null;
  }

  /** Stamped lines so far. */
  lines(): LrcLine[] {
    return this.times.map((time, i) => ({ time, text: this.texts[i] }));
  }
}
