/**
 * Multi-track Web Audio player. Every loaded track starts together at the same
 * position and has its own gain, so switching between "original", "karaoke",
 * "vocals only" or a single instrument is just a gain change (no seek, no gap).
 * AudioBufferSourceNodes are one-shot, so every play/seek creates a fresh set.
 */
export class TrackPlayer {
  private ctx: AudioContext | null = null;
  private tracks = new Map<string, AudioBuffer>();
  private gainNodes = new Map<string, GainNode>();
  private srcs: AudioBufferSourceNode[] = [];
  private master: GainNode | null = null;
  private wanted: Record<string, number> = {};
  private startedAt = 0; // ctx time when playback (re)started
  private offset = 0; // song position at startedAt
  private _playing = false;
  private volume = 1;
  private endToken = 0;
  private _duration = 0;
  onEnded: (() => void) | null = null;

  get loaded(): boolean {
    return this.tracks.size > 0;
  }

  get duration(): number {
    return this._duration;
  }

  get playing(): boolean {
    return this._playing;
  }

  get currentTime(): number {
    if (!this._playing || !this.ctx) return this.offset;
    return Math.max(0, Math.min(this._duration, this.offset + (this.ctx.currentTime - this.startedAt)));
  }

  /** Names of the loaded tracks. */
  get names(): string[] {
    return [...this.tracks.keys()];
  }

  /** Current gain per loaded track (0 for tracks that were not asked for). */
  gains(): Record<string, number> {
    return Object.fromEntries(this.names.map((n) => [n, this.wanted[n] ?? 0]));
  }

  /** Replace all tracks. They should have the same length and sample rate. */
  load(tracks: Record<string, AudioBuffer>): void {
    this.stopSources();
    this._playing = false;
    this.offset = 0;
    this.tracks = new Map(Object.entries(tracks));
    this._duration = Math.max(0, ...[...this.tracks.values()].map((b) => b.duration));
    // Gain nodes belong to the previous song's track names; rebuild lazily.
    for (const g of this.gainNodes.values()) g.disconnect();
    this.gainNodes.clear();
  }

  unloadTracks(): void {
    this.load({});
  }

  private ensureCtx(): AudioContext {
    if (!this.ctx) {
      const rate = [...this.tracks.values()][0]?.sampleRate ?? 44100;
      this.ctx = new AudioContext({ sampleRate: rate, latencyHint: 'playback' });
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
    }
    for (const name of this.tracks.keys()) {
      if (!this.gainNodes.has(name)) {
        const g = this.ctx.createGain();
        g.connect(this.master as GainNode);
        this.gainNodes.set(name, g);
      }
    }
    this.applyGains();
    return this.ctx;
  }

  private applyGains(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const [name, g] of this.gainNodes) g.gain.setTargetAtTime(this.wanted[name] ?? 0, t, 0.015);
    this.master?.gain.setTargetAtTime(this.volume, t, 0.015);
  }

  /** Set the level of each track (0–1.5). Tracks not listed become silent. */
  setGains(levels: Record<string, number>): void {
    this.wanted = {};
    for (const [k, v] of Object.entries(levels)) this.wanted[k] = Math.max(0, Math.min(1.5, v));
    this.applyGains();
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    this.applyGains();
  }

  async play(): Promise<void> {
    if (!this.loaded || this._playing) return;
    const ctx = this.ensureCtx();
    if (ctx.state === 'suspended') await ctx.resume();
    if (this.offset >= this._duration - 0.01) this.offset = 0;
    const token = ++this.endToken;
    const when = ctx.currentTime + 0.03;
    const srcs: AudioBufferSourceNode[] = [];
    let longest: AudioBufferSourceNode | null = null;
    for (const [name, buf] of this.tracks) {
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.connect(this.gainNodes.get(name) as GainNode);
      s.start(when, Math.min(this.offset, buf.duration));
      srcs.push(s);
      if (longest === null || buf.duration >= (longest.buffer?.duration ?? 0)) longest = s;
    }
    if (longest) {
      longest.onended = () => {
        if (token !== this.endToken) return; // stopped by pause/seek, not by reaching the end
        this._playing = false;
        this.offset = this._duration;
        this.srcs = [];
        this.onEnded?.();
      };
    }
    this.srcs = srcs;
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
    this.offset = Math.max(0, Math.min(this._duration, t));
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
