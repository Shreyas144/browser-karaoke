/** Turn the chosen source (file, video or YouTube link) into decoded audio, once. */
import { decodeFile, MAX_SECONDS, TooLongError } from './audio/decode';
import { cleanSearchText } from './lib/lyricsMatch';
import { formatBytes } from './lib/format';
import { helperAudio, helperInfo } from './yt/helper';
import { st } from './state';

/** `fraction` is null while the step has no measurable progress. */
export type StatusFn = (text: string, fraction: number | null) => void;

/**
 * Decoded audio for `st.src`. Decoded once and kept (Redo and Compare reuse it)
 * until the source changes. Video files work when the browser can read their
 * audio track (mp4, webm, mov); YouTube needs the local helper.
 */
export async function ensureAudio(signal: AbortSignal, status: StatusFn): Promise<AudioBuffer> {
  const src = st.src;
  if (!src) throw new Error('No song chosen yet.');
  if (st.audio && st.audioFor === src) return st.audio;

  let blob: Blob;
  if (src.kind === 'youtube') {
    const id = src.ytId as string;
    status('Asking YouTube about the video…', null);
    const info = await helperInfo(id, signal);
    if (info.title) {
      src.name = info.title;
      src.query = cleanSearchText(info.title);
    }
    src.duration = info.duration;
    if (info.duration > MAX_SECONDS) throw new TooLongError(info.duration);
    status('Getting the audio from YouTube…', null);
    blob = await helperAudio(id, signal, (loaded, total) => {
      status(`Receiving the audio · ${formatBytes(loaded)}`, total > 0 ? loaded / total : null);
    });
  } else {
    blob = src.file as File;
  }
  signal.throwIfAborted();
  status(src.kind === 'video' ? 'Taking the sound out of the video…' : 'Reading the audio…', null);
  let buf: AudioBuffer;
  try {
    buf = await decodeFile(blob);
  } catch (err) {
    if (err instanceof TooLongError) throw err;
    throw new Error(
      src.kind === 'video'
        ? 'The sound could not be read from this video. Try an mp4 or webm file, or save its audio first.'
        : 'This file could not be decoded. Try mp3, m4a, flac, wav or ogg.',
    );
  }
  signal.throwIfAborted();
  src.duration = buf.duration;
  st.audio = buf;
  st.audioFor = src;
  return buf;
}

/** Forget the decoded audio (a different source was chosen, or the user started over). */
export function forgetAudio(): void {
  st.audio = null;
  st.audioFor = null;
}
