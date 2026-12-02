import { activeLineIndex, type Lrc, type LrcLine } from '../lib/lrc';

/**
 * Renders lyrics and highlights the current line for a playback time.
 * Synced (LRC) lines are clickable to seek. Plain lyrics render without highlight.
 */
export class LyricsView {
  private lines: LrcLine[] = [];
  private els: HTMLElement[] = [];
  private current = -2;
  private fileOffsetSec = 0;
  private nudgeSec = 0;
  private synced = false;
  private userScrollUntil = 0;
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

  clear(message = 'No lyrics loaded.'): void {
    this.lines = [];
    this.els = [];
    this.synced = false;
    this.current = -2;
    this.box.replaceChildren(Object.assign(document.createElement('p'), { className: 'lyric-empty', textContent: message }));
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
    this.els = this.lines.map((l) => {
      const p = document.createElement('p');
      p.className = 'lyric';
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
    this.box.replaceChildren(...this.els);
    if (this.els.length === 0) this.clear('The lyrics file had no timed lines.');
  }

  /** Call every animation frame with the playback position. */
  update(t: number): void {
    if (!this.synced || this.lines.length === 0) return;
    const idx = activeLineIndex(this.lines, t + this.fileOffsetSec + this.nudgeSec);
    if (idx === this.current) return;
    const prev = this.current;
    this.current = idx;
    for (let i = 0; i < this.els.length; i++) {
      const el = this.els[i];
      el.classList.toggle('current', i === idx);
      el.classList.toggle('past', i < idx);
      el.classList.toggle('next', i === idx + 1);
    }
    const el = this.els[Math.max(0, idx)];
    if (el && performance.now() > this.userScrollUntil) {
      const top = el.offsetTop - this.box.clientHeight / 2 + el.clientHeight / 2;
      this.box.scrollTo({ top, behavior: Math.abs(idx - prev) > 3 ? 'auto' : 'smooth' });
    }
  }
}
