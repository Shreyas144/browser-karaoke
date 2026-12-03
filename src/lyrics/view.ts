import { activeLineIndex, type Lrc, type LrcLine } from '../lib/lrc';

/**
 * Renders lyrics and follows the playback position: past lines fade, the
 * current line is highlighted with a left-to-right fill, the next one is
 * emphasised. Synced (LRC) lines are clickable to seek. Plain lyrics render
 * without highlight. It only needs a time, so it follows whichever track plays.
 */
export class LyricsView {
  private lines: LrcLine[] = [];
  private els: HTMLElement[] = [];
  private current = -2;
  private fileOffsetSec = 0;
  private nudgeSec = 0;
  private synced = false;
  private userScrollUntil = 0;
  private readonly reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  onSeek: ((t: number) => void) | null = null;

  constructor(private readonly box: HTMLElement) {
    const markUserScroll = () => {
      this.userScrollUntil = performance.now() + 3000;
    };
    box.addEventListener('wheel', markUserScroll, { passive: true });
    box.addEventListener('touchmove', markUserScroll, { passive: true });
  }

  get isSynced(): boolean {
    return this.synced;
  }

  get hasLyrics(): boolean {
    return this.lines.length > 0;
  }

  get lineCount(): number {
    return this.lines.length;
  }

  get nudge(): number {
    return this.nudgeSec;
  }

  /** Shift lyric timing by `delta` seconds (positive = lyrics appear earlier). */
  adjustNudge(delta: number): number {
    this.nudgeSec = Math.round((this.nudgeSec + delta) * 10) / 10;
    this.current = -2;
    return this.nudgeSec;
  }

  resetNudge(): void {
    this.nudgeSec = 0;
    this.current = -2;
  }

  /** Show a status line instead of lyrics ("Looking for…", "Lyrics are off"). */
  message(text: string): void {
    this.lines = [];
    this.els = [];
    this.synced = false;
    this.current = -2;
    this.box.scrollTop = 0;
    this.box.replaceChildren(Object.assign(document.createElement('p'), { className: 'ly-msg', textContent: text }));
  }

  setLrc(lrc: Lrc): void {
    this.synced = true;
    this.fileOffsetSec = lrc.offsetMs / 1000;
    this.render(lrc.lines);
  }

  setPlain(lines: readonly string[]): void {
    this.synced = false;
    this.fileOffsetSec = 0;
    this.render(lines.map((text) => ({ time: 0, text })));
  }

  private render(lines: readonly LrcLine[]): void {
    this.lines = [...lines];
    this.current = -2;
    this.box.scrollTop = 0;
    this.els = this.lines.map((l, i) => {
      const p = document.createElement('p');
      p.className = this.synced ? 'ln' : 'ln plain';
      p.dataset.i = String(i);
      p.textContent = l.text === '' ? '♪' : l.text;
      if (l.text === '') p.classList.add('gap');
      if (this.synced) {
        p.tabIndex = 0;
        p.title = 'Jump here';
        const go = () => this.onSeek?.(Math.max(0, l.time - this.fileOffsetSec - this.nudgeSec));
        p.addEventListener('click', go);
        p.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') go();
        });
      }
      return p;
    });
    if (this.els.length === 0) {
      this.message('The lyrics had no timed lines.');
      return;
    }
    this.box.replaceChildren(...this.els);
  }

  /** Call every animation frame with the playback position and the song length. */
  update(t: number, songSeconds: number): void {
    if (!this.synced || this.lines.length === 0) return;
    const tt = t + this.fileOffsetSec + this.nudgeSec;
    const idx = activeLineIndex(this.lines, tt);
    if (idx !== this.current) {
      const prev = this.current;
      this.current = idx;
      for (let i = 0; i < this.els.length; i++) {
        const e = this.els[i];
        e.classList.toggle('cur', i === idx);
        e.classList.toggle('past', i < idx);
        e.classList.toggle('up', i === idx + 1);
        if (i !== idx) e.style.removeProperty('--fill');
      }
      const target = this.els[Math.max(0, idx)];
      if (target && performance.now() > this.userScrollUntil) {
        const top = target.offsetTop - this.box.clientHeight / 2 + target.offsetHeight / 2;
        const far = Math.abs(idx - prev) > 3 || this.reduceMotion.matches;
        this.box.scrollTo({ top: idx < 0 ? 0 : top, behavior: far ? 'auto' : 'smooth' });
      }
    }
    if (idx >= 0) {
      const start = this.lines[idx].time;
      const end = idx + 1 < this.lines.length ? this.lines[idx + 1].time : songSeconds + this.fileOffsetSec + this.nudgeSec;
      const span = Math.max(0.1, end - start);
      const fill = Math.max(0, Math.min(100, ((tt - start) / span) * 100));
      this.els[idx].style.setProperty('--fill', `${fill.toFixed(1)}%`);
    }
  }
}
