/**
 * Two-track Web Audio player: instrumental + vocals, started together so the
 * vocal level can be changed live. AudioBufferSourceNodes are one-shot, so
 * every play/seek creates a fresh pair.
 */
export class KaraokePlayer {
  private ctx: AudioContext | null = null;
  private inst: AudioBuffer | null = null;
  private voc: AudioBuffer | null = null;
  private srcs: AudioBufferSourceNode[] = [];
  private instGain: GainNode | null = null;
  private vocGain: GainNode | null = null;
  private master: GainNode | null = null;
  private startedAt = 0; // ctx time when playback (re)started
  private offset = 0; // song position at startedAt
  private _playing = false;
  private vocalLevel = 0;
  private instLevel = 1;
  private volume = 1;
  private endToken = 0;
  onEnded: (() => void) | null = null;

  get loaded(): boolean {
    return this.inst !== null;
  }

  get duration(): number {
    return this.inst?.duration ?? 0;
  }

  get playing(): boolean {
    return this._playing;
  }

  get currentTime(): number {
    if (!this._playing || !this.ctx) return this.offset;
    return Math.min(this.duration, this.offset + (this.ctx.currentTime - this.startedAt));
  }

  load(instrumental: AudioBuffer, vocals: AudioBuffer): void {
    this.stopSources();
    this._playing = false;
    this.inst = instrumental;
    this.voc = vocals;
    this.offset = 0;
  }

  unloadTracks(): void {
    this.stopSources();
    this._playing = false;
    this.inst = null;
    this.voc = null;
    this.offset = 0;
  }

  private ensureCtx(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: this.inst?.sampleRate ?? 44100, latencyHint: 'playback' });
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.instGain = this.ctx.createGain();
      this.vocGain = this.ctx.createGain();
      this.instGain.connect(this.master);
      this.vocGain.connect(this.master);
      this.applyGains();
    }
    return this.ctx;
  }

  private applyGains(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.instGain?.gain.setTargetAtTime(this.instLevel, t, 0.015);
    this.vocGain?.gain.setTargetAtTime(this.vocalLevel, t, 0.015);
    this.master?.gain.setTargetAtTime(this.volume, t, 0.015);
  }

  /** 0 = vocals removed, 1 = original vocal level. */
  setVocalLevel(v: number): void {
    this.vocalLevel = Math.max(0, Math.min(1.5, v));
    this.applyGains();
  }

  setInstrumentalLevel(v: number): void {
    this.instLevel = Math.max(0, Math.min(1.5, v));
    this.applyGains();
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    this.applyGains();
  }

  async play(): Promise<void> {
    if (!this.inst || !this.voc || this._playing) return;
    const ctx = this.ensureCtx();
    if (ctx.state === 'suspended') await ctx.resume();
    if (this.offset >= this.duration - 0.01) this.offset = 0;
    const token = ++this.endToken;
    const a = ctx.createBufferSource();
    a.buffer = this.inst;
    a.connect(this.instGain as GainNode);
    const b = ctx.createBufferSource();
    b.buffer = this.voc;
    b.connect(this.vocGain as GainNode);
    const when = ctx.currentTime + 0.03;
    a.start(when, this.offset);
    b.start(when, this.offset);
    a.onended = () => {
      if (token !== this.endToken) return; // stopped by pause/seek, not by reaching the end
      this._playing = false;
      this.offset = this.duration;
      this.srcs = [];
      this.onEnded?.();
    };
    this.srcs = [a, b];
    this.startedAt = when;
    this._playing = true;
  }

  pause(): void {
    if (!this._playing) return;
    this.offset = this.currentTime;
    this.stopSources();
    this._playing = false;
  }

  async toggle(): Promise<void> {
    if (this._playing) this.pause();
    else await this.play();
  }

  async seek(t: number): Promise<void> {
    const wasPlaying = this._playing;
    if (wasPlaying) this.pause();
    this.offset = Math.max(0, Math.min(this.duration, t));
    if (wasPlaying) await this.play();
  }

  private stopSources(): void {
    this.endToken++;
    for (const s of this.srcs) {
      try {
        s.onended = null;
        s.stop();
        s.disconnect();
      } catch {
        /* already stopped */
      }
    }
    this.srcs = [];
  }
}
