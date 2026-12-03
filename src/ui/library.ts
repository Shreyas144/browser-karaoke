/**
 * The one-day library, as the person sees it: "Your recent songs" on the first page, and the
 * "Saved in this browser" note on the Done page. Songs are saved after a run, deleted 24 hours
 * after they were made (checked when the page opens, every minute, and when the tab comes back),
 * and can be removed by hand.
 */
import { isModelType, modelInfo } from '../engine/models';
import { baseName, formatClock } from '../lib/format';
import { timeLeftLabel, type SongRecord } from '../lib/library';
import { LibraryFullError, saveFinished } from '../library/songs';
import { deleteSong, deleteSongs, libraryAvailable, listSongs, patchLyrics, purgeExpired, sweepOrphans } from '../library/store';
import { st, type RunResult, type Source } from '../state';
import { $, ICON, el, toast } from './dom';
import { currentLyrics, onLyricsRemembered } from './lyricsCard';

/** The library id of each song that was saved or opened from the library, by the Source object that stands for it. */
const savedIds = new WeakMap<Source, string>();

export const savedIdOf = (src: Source | null): string | null => (src ? (savedIds.get(src) ?? null) : null);
/** Mark `src` as the song stored under `id` (a song opened from the library). Redo then replaces that copy. */
export const markSaved = (src: Source, id: string): void => void savedIds.set(src, id);

export interface LibraryHooks {
  /** Open the saved song with this id. */
  onOpen(id: string): void;
}

// ---------------------------------------------------------------- the note on the Done page

type Note =
  | { kind: 'none' }
  | { kind: 'saving' }
  | { kind: 'saved'; rec: SongRecord }
  | { kind: 'failed'; reason: string }
  | { kind: 'removed' }
  | { kind: 'gone' };

let note: Note = { kind: 'none' };

export function setNote(n: Note): void {
  note = n;
  const box = $('saved');
  const text = $('saved-tx');
  box.hidden = n.kind === 'none';
  $('saved-rm').hidden = n.kind !== 'saved';
  box.classList.toggle('bad', n.kind === 'failed');
  switch (n.kind) {
    case 'saving':
      text.textContent = 'Saving this song in your browser for 1 day…';
      break;
    case 'saved':
      text.textContent = `Saved in this browser · ${timeLeftLabel(n.rec.expiresAt - Date.now())}.`;
      break;
    case 'failed':
      text.textContent = `Not saved: ${n.reason}`;
      break;
    case 'removed':
      text.textContent = 'Removed from this browser.';
      break;
    case 'gone':
      text.textContent = 'No longer saved in this browser. Download what you want to keep.';
      break;
    default:
      text.textContent = '';
  }
}

function reasonFor(err: unknown): string {
  if (err instanceof LibraryFullError || (err as { name?: string })?.name === 'QuotaExceededError') {
    return 'there is not enough room in this browser. Download the files you want.';
  }
  return 'this browser would not store it. Download the files you want.';
}

// ---------------------------------------------------------------- saving

const lyricsOf = (src: Source) => (st.src === src ? currentLyrics() : null);
let chain: Promise<unknown> = Promise.resolve();

/**
 * Keep a finished song for a day. Saves run one after another. A song saved again from the same
 * source (Redo) replaces its earlier copy. Resolves when done; never rejects.
 */
export function keepFinished(src: Source, audio: AudioBuffer, result: RunResult): Promise<void> {
  const job = chain.then(() => save(src, audio, result));
  chain = job;
  return job;
}

async function save(src: Source, audio: AudioBuffer, result: RunResult): Promise<void> {
  const showing = () => st.result === result;
  if (!libraryAvailable()) {
    if (showing()) setNote({ kind: 'failed', reason: 'this browser does not allow keeping songs.' });
    return;
  }
  if (showing()) setNote({ kind: 'saving' });
  try {
    const rec = await saveFinished({ src, audio, result, lyrics: lyricsOf(src) });
    const earlier = savedIds.get(src);
    savedIds.set(src, rec.id);
    if (earlier) await deleteSong(earlier).catch(() => undefined);
    if (showing()) setNote({ kind: 'saved', rec });
    // Lyrics can arrive while the audio is being written; keep them too.
    const l = lyricsOf(src);
    if (l && l.text !== rec.lyrics?.text) await patchLyrics(rec.id, l).catch(() => undefined);
  } catch (err) {
    console.warn('Could not keep the song:', err);
    if (showing()) setNote({ kind: 'failed', reason: reasonFor(err) });
  }
  await refreshLibrary();
}

// ---------------------------------------------------------------- the list

function modelLabel(id: string): string {
  return isModelType(id) ? modelInfo(id).label : id;
}

function row(rec: SongRecord, now: number): HTMLLIElement {
  const icon = rec.kind === 'youtube' ? ICON.yt : rec.kind === 'video' ? ICON.film : ICON.music;
  const name = baseName(rec.name);
  const open = el('button', { type: 'button', className: 'rc-open' });
  open.dataset.open = rec.id;
  open.innerHTML = `<span class="rc-ic">${icon}</span><span class="rc-tx"><b></b><small></small></span><span class="rc-go">Open</span>`;
  open.querySelector('b')!.textContent = name;
  open.querySelector('small')!.textContent = `${formatClock(rec.duration)} · ${modelLabel(rec.run.model)} · ${timeLeftLabel(rec.expiresAt - now)}`;
  open.title = `Open “${name}”`;
  const del = el('button', { type: 'button', className: 'rc-x', title: 'Delete this saved song' });
  del.dataset.del = rec.id;
  del.setAttribute('aria-label', `Delete “${name}”`);
  del.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';
  return el('li', {}, open, del);
}

function renderList(recs: readonly SongRecord[]): void {
  const now = Date.now();
  $('recent').hidden = recs.length === 0;
  $('recent-list').replaceChildren(...recs.map((r) => row(r, now)));
}

/** Delete what is past its day, then redraw the list and the note. Safe to call at any time. */
export async function refreshLibrary(): Promise<void> {
  if (!libraryAvailable()) {
    $('recent').hidden = true;
    return;
  }
  try {
    await purgeExpired();
    const recs = await listSongs();
    renderList(recs);
    const id = savedIdOf(st.src);
    if (id && (note.kind === 'saved' || note.kind === 'gone')) {
      const rec = recs.find((r) => r.id === id);
      if (rec) setNote({ kind: 'saved', rec });
      else setNote({ kind: 'gone' });
    }
  } catch (err) {
    console.warn('The song library could not be read:', err);
    $('recent').hidden = true;
  }
}

async function removeCurrent(): Promise<void> {
  const id = savedIdOf(st.src);
  if (!id) return;
  await deleteSong(id).catch(() => undefined);
  setNote({ kind: 'removed' });
  await refreshLibrary();
}

export function initLibrary(hooks: LibraryHooks): void {
  $('recent-list').addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const open = t.closest<HTMLElement>('[data-open]');
    if (open) {
      hooks.onOpen(open.dataset.open as string);
      return;
    }
    const del = t.closest<HTMLElement>('[data-del]');
    if (del) {
      if (!confirm('Delete this saved song from this browser? You would have to make it again.')) return;
      await deleteSong(del.dataset.del as string).catch(() => undefined);
      await refreshLibrary();
    }
  });
  $('recent-clear').addEventListener('click', async () => {
    const n = $('recent-list').children.length;
    if (!confirm(`Delete ${n === 1 ? 'the saved song' : `all ${n} saved songs`} from this browser? You would have to make ${n === 1 ? 'it' : 'them'} again.`)) return;
    await deleteSongs((await listSongs()).map((r) => r.id)).catch(() => undefined);
    if (note.kind === 'saved') setNote({ kind: 'gone' });
    toast('Deleted.');
    await refreshLibrary();
  });
  $('saved-rm').addEventListener('click', () => void removeCurrent());

  onLyricsRemembered((lyrics) => {
    const id = savedIdOf(st.src);
    if (id) void patchLyrics(id, lyrics).catch(() => undefined);
  });

  setInterval(() => void refreshLibrary(), 60_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshLibrary();
  });
  // Loose files from an interrupted save go first, before this page saves anything.
  void sweepOrphans()
    .catch(() => undefined)
    .then(() => refreshLibrary());
}
