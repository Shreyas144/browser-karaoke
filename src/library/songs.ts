/** Save a finished song into the library, and bring one back. Glue between the app's audio and src/library/store.ts. */
import { SAMPLE_RATE } from 'unblend';
import { decodeFile } from '../audio/decode';
import { LIBRARY_MAX_BYTES, LIBRARY_TTL_MS, wavBytes, type SavedLyrics, type SongRecord } from '../lib/library';
import { encodeWav16 } from '../lib/wav';
import type { RunResult, Source } from '../state';
import { deleteSong, getLiveRecord, getTrack, makeRoom, saveSong, type SongPart } from './store';

export class LibraryFullError extends Error {
  constructor() {
    super('There is not enough room in this browser to keep this song.');
  }
}

export interface FinishedSong {
  src: Source;
  audio: AudioBuffer;
  result: RunResult;
  lyrics: SavedLyrics | null;
}

const wavPart = (name: string, channels: readonly Float32Array[], rate: number): SongPart & { bytes: number } => ({
  name,
  bytes: wavBytes(channels[0].length, channels.length),
  make: () => new Blob([encodeWav16(channels, rate)], { type: 'audio/wav' }),
});

/** Store a finished song for a day. Makes room first (oldest songs go). Rejects with LibraryFullError when it cannot fit. */
export async function saveFinished(song: FinishedSong, now = Date.now()): Promise<SongRecord> {
  const { src, audio, result: r } = song;
  const original = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, c) => audio.getChannelData(c));
  const parts = [
    wavPart('original', original, audio.sampleRate),
    wavPart('inst', r.instrumental, SAMPLE_RATE),
    wavPart('vocals', r.vocals, SAMPLE_RATE),
    ...Object.entries(r.stems).map(([name, ch]) => wavPart(name, ch, SAMPLE_RATE)),
  ];
  const bytes = parts.reduce((n, p) => n + p.bytes, 0);
  if (bytes > LIBRARY_MAX_BYTES || !(await makeRoom(bytes, now))) throw new LibraryFullError();

  const rec: SongRecord = {
    id: crypto.randomUUID(),
    name: src.name,
    kind: src.kind,
    query: src.query,
    duration: audio.duration,
    createdAt: now,
    expiresAt: now + LIBRARY_TTL_MS,
    bytes,
    tracks: parts.map((p) => p.name),
    run: {
      model: r.model,
      precision: r.precision,
      backend: r.backend,
      method: r.method,
      shifts: r.shifts,
      vlevel: r.vlevel,
      level: r.level,
      offerVocals: r.offerVocals,
      wallMs: r.wallMs,
      loadMs: r.loadMs,
      songSeconds: r.songSeconds,
    },
    lyrics: song.lyrics,
  };
  if (src.ytId) rec.ytId = src.ytId;
  await saveSong(rec, parts);
  return rec;
}

/** A saved song brought back: its record and every track, decoded and ready for the player. */
export async function loadSong(id: string): Promise<{ rec: SongRecord; tracks: Record<string, AudioBuffer> }> {
  const rec = await getLiveRecord(id);
  if (!rec) throw new Error('That song is no longer saved here.');
  const tracks: Record<string, AudioBuffer> = {};
  try {
    for (const name of rec.tracks) {
      const blob = await getTrack(id, name);
      if (!blob) throw new Error(`Track ${name} is missing`);
      tracks[name] = await decodeFile(blob);
    }
  } catch (err) {
    console.warn('Saved song unreadable:', err);
    await deleteSong(id).catch(() => undefined);
    throw new Error('This saved song is damaged, so it was removed.');
  }
  return { rec, tracks };
}
