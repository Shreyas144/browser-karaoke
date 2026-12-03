/**
 * Which tracks the player mixes for each choice in the "which track to hear" row.
 * Player buffers are named: `original`, `inst` (the karaoke track), `vocals`, and
 * one per instrument stem (`drums`, `bass`, `other`, `guitar`, `piano`).
 */

export const MAIN_TRACKS = ['original', 'karaoke', 'vocals', 'mix'] as const;
export type MainTrack = (typeof MAIN_TRACKS)[number];

export type Gains = Record<string, number>;

export interface TrackContext {
  /** Vocals left in the karaoke track, 0–1 (Professional setting). */
  karaokeVocals: number;
  /** Vocal level of "Custom mix", 0–1. */
  mixVocals: number;
}

export function isMainTrack(t: string): t is MainTrack {
  return (MAIN_TRACKS as readonly string[]).includes(t);
}

/** Buffer gains for a track choice. Buffers not listed are silent. */
export function gainsFor(track: string, ctx: TrackContext): Gains {
  switch (track) {
    case 'original':
      return { original: 1 };
    case 'karaoke':
      return { inst: 1, vocals: ctx.karaokeVocals };
    case 'vocals':
      return { vocals: 1 };
    case 'mix':
      return { inst: 1, vocals: ctx.mixVocals };
    default:
      return { [track]: 1 }; // a single instrument stem
  }
}

/** Instrument stems a model can offer solo (everything except the vocal stem), in a friendly order. */
export function instrumentList(modelStems: readonly string[]): string[] {
  const order = ['drums', 'bass', 'guitar', 'piano', 'other'];
  const inst = modelStems.filter((s) => s !== 'vocals');
  return [...inst].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}

/** True when the model splits the instruments (more than "vocals + the rest"). */
export function splitsInstruments(modelStems: readonly string[]): boolean {
  return instrumentList(modelStems).length > 1;
}

const NAMES: Record<string, string> = {
  original: 'Original song',
  karaoke: 'Karaoke: vocals removed',
  vocals: 'Vocals only',
  mix: 'Custom mix',
  drums: 'Drums only',
  bass: 'Bass only',
  guitar: 'Guitar only',
  piano: 'Piano only',
  other: 'Other instruments only',
};

/** Line shown above the seek bar. */
export function trackTitle(track: string, karaokeVocalsPct: number): string {
  if (track === 'karaoke' && karaokeVocalsPct > 0) return `Karaoke: vocals at ${karaokeVocalsPct}%`;
  return NAMES[track] ?? `${track[0]?.toUpperCase() ?? ''}${track.slice(1)} only`;
}
