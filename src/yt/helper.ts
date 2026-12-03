/**
 * Client for the optional local YouTube helper (scripts/yt-helper.mjs).
 * A static page cannot fetch YouTube audio itself, so the helper runs on the
 * user's own computer and the page talks to it over loopback.
 */

export const HELPER_URL = 'http://127.0.0.1:8787';

export const HELPER_HELP =
  'YouTube links need a small helper running on this computer. Double-click start-youtube-helper.cmd in the project folder (or run “npm run yt-helper” in a terminal), leave it open, then press Next again. Or save the audio yourself and drop the file here.';

/** The helper is not running, or the browser blocked access to it. */
export class HelperUnavailableError extends Error {
  constructor() {
    super(HELPER_HELP);
    this.name = 'HelperUnavailableError';
  }
}

export interface VideoInfo {
  title: string;
  /** Seconds. */
  duration: number;
  uploader: string;
}

async function call(path: string, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${HELPER_URL}${path}`, { signal, cache: 'no-store' });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new HelperUnavailableError();
  }
  if (!res.ok) {
    let msg = `The helper answered HTTP ${res.status}.`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = `YouTube: ${j.error}`;
    } catch {
      /* keep the generic message */
    }
    throw new Error(msg);
  }
  return res;
}

export interface HelperHealth {
  /** Reachable, and yt-dlp and ffmpeg are installed. */
  ok: boolean;
  /** The helper answered (it may still lack yt-dlp or ffmpeg). */
  reachable: boolean;
  reason?: string;
}

/** Is the helper reachable (and are yt-dlp and ffmpeg installed)? Never throws. */
export async function helperHealth(timeoutMs = 2000): Promise<HelperHealth> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await call('/health', ac.signal);
    const j = (await res.json()) as { ok?: boolean; error?: string };
    return j.ok ? { ok: true, reachable: true } : { ok: false, reachable: true, reason: j.error ?? 'yt-dlp is not installed.' };
  } catch (err) {
    return { ok: false, reachable: !(err instanceof HelperUnavailableError), reason: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

export async function helperInfo(id: string, signal?: AbortSignal): Promise<VideoInfo> {
  const res = await call(`/info?v=${encodeURIComponent(id)}`, signal);
  const j = (await res.json()) as Partial<VideoInfo>;
  return { title: j.title ?? '', duration: Number(j.duration ?? 0), uploader: j.uploader ?? '' };
}

/** Download the audio. `onProgress` reports bytes received (the helper sends the file after yt-dlp finishes). */
export async function helperAudio(id: string, signal: AbortSignal | undefined, onProgress: (loaded: number, total: number) => void): Promise<Blob> {
  const res = await call(`/audio?v=${encodeURIComponent(id)}`, signal);
  const total = Number(res.headers.get('content-length') ?? 0);
  if (!res.body) return res.blob();
  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as Uint8Array<ArrayBuffer>);
    loaded += value.length;
    onProgress(loaded, total);
  }
  return new Blob(chunks, { type: res.headers.get('content-type') ?? 'audio/mp4' });
}
