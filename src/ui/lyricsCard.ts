/** The lyrics card on the Done page: automatic LRCLIB lookup, hand search, paste, tap-to-sync, timing. */
import { looksLikeLrc, parseLrc, plainToLines, toLrc, type LrcLine } from '../lib/lrc';
import { baseName, formatBytes, formatClock, safeFileName } from '../lib/format';
import type { SavedLyrics } from '../lib/library';
import { STT_LANGUAGES, STT_MODELS, isSttLanguage, isSttModel, sttModelInfo } from '../lib/stt';
import { SAMPLE_RATE } from 'unblend';
import { isSttCached } from '../stt/client';
import { sttKind, writeLyrics } from '../stt/write';
import { pickBestHit } from '../lib/lyricsMatch';
import { LyricsView } from '../lyrics/view';
import { TapSync } from '../lyrics/tapsync';
import { rankHits, searchLrclib, type LrclibHit } from '../lyrics/lrclib';
import { player, settings, st, updateSettings, type Source } from '../state';
import { $, downloadData, el } from './dom';

const view = new LyricsView($('ly-body'));

/** Lyrics already found (or supplied) for a source, so Redo and on/off do not look them up again. */
let cache: { forSrc: Source; text: string; tag: string } | null = null;
let lookup: AbortController | null = null;
let search: AbortController | null = null;
let tap: TapSync | null = null;
/** The speech-to-text job, while it runs. */
let writing: AbortController | null = null;
/** Lines the last "write it out" produced, kept for Save .lrc. */
let written: LrcLine[] = [];

const setTag = (t: string) => ($('ly-tag').textContent = t);

function songSeconds(): number {
  return st.audio?.duration ?? player.duration;
}

function showCta(on: boolean): void {
  $('ly-cta').hidden = !on || !st.result;
}

function showText(text: string, tag: string): void {
  showCta(false);
  if (looksLikeLrc(text)) {
    view.resetNudge();
    view.setLrc(parseLrc(text));
    $('nudge').textContent = '0.0 s';
    $<HTMLTextAreaElement>('tap-text').value = parseLrc(text)
      .lines.map((l) => l.text)
      .filter(Boolean)
      .join('\n');
    setTag(tag);
  } else {
    const lines = plainToLines(text);
    if (lines.length === 0) {
      view.message('That text has no lyrics lines.');
      setTag('');
      return;
    }
    view.setPlain(lines);
    $<HTMLTextAreaElement>('tap-text').value = lines.join('\n');
    setTag(tag.replace(/^Synced/, 'Plain text, not timed'));
  }
}

function remember(text: string, tag: string): void {
  if (st.src) cache = { forSrc: st.src, text, tag };
  showText(text, tag);
  onRemembered?.({ text, tag });
}

/** Told whenever lyrics are found or changed for the current song (the library keeps them with the song). */
let onRemembered: ((lyrics: SavedLyrics) => void) | null = null;
export function onLyricsRemembered(fn: (lyrics: SavedLyrics) => void): void {
  onRemembered = fn;
}

/** The lyrics known for the current song, if any. */
export function currentLyrics(): SavedLyrics | null {
  return cache && cache.forSrc === st.src ? { text: cache.text, tag: cache.tag } : null;
}

/** Give the current song lyrics that were saved earlier, so they are shown without a new lookup. */
export function restoreLyrics(lyrics: SavedLyrics | null): void {
  cache = lyrics && st.src ? { forSrc: st.src, text: lyrics.text, tag: lyrics.tag } : null;
}

async function autoLookup(): Promise<void> {
  const src = st.src;
  if (!src) return;
  lookup?.abort();
  const ac = new AbortController();
  lookup = ac;
  view.message('Looking for synced lyrics…');
  setTag('lrclib.net');
  showCta(false);
  try {
    const q = src.query.trim();
    if (q === '') throw new NotFound();
    const hits = await searchLrclib(q, ac.signal);
    if (ac.signal.aborted) return;
    const pick = pickBestHit(hits, songSeconds());
    if (!pick) throw new NotFound();
    const text = (pick.synced ? pick.hit.syncedLyrics : pick.hit.plainLyrics) ?? '';
    remember(text, `${pick.synced ? 'Synced' : 'Plain text, not timed'} · lrclib.net`);
    $<HTMLInputElement>('lrclib-q').value = `${pick.hit.artistName} ${pick.hit.trackName}`;
  } catch (err) {
    if (ac.signal.aborted || (err as Error).name === 'AbortError') return;
    if (err instanceof NotFound) {
      view.message('No matching lyrics found. Search by hand, paste your own, tap them in, or have them written out from the vocals.');
      setTag('Not found');
      showCta(true);
    } else {
      view.message('Could not reach lrclib.net. Check the connection, paste lyrics, or have them written out from the vocals.');
      setTag('Offline');
      showCta(true);
    }
  }
}
class NotFound extends Error {}

/** Show lyrics for the current song according to the settings (on/off), reusing what was found already. */
export function refreshLyrics(): void {
  const on = settings.lyrics !== 'off';
  $<HTMLInputElement>('ly-on').checked = on;
  if (!on) {
    lookup?.abort();
    view.message('Lyrics are off. Switch them on to show them here.');
    setTag('Off');
    showCta(false);
    return;
  }
  if (cache && cache.forSrc === st.src) {
    showText(cache.text, cache.tag);
    return;
  }
  void autoLookup();
}

/** A different song was chosen: forget its lyrics and the editor state. */
export function resetLyrics(): void {
  lookup?.abort();
  search?.abort();
  writing?.abort();
  written = [];
  cache = null;
  tap = null;
  showCta(false);
  sttIdle('');
  $('stt-save').hidden = true;
  view.message('');
  setTag('');
  $<HTMLTextAreaElement>('lrc-text').value = '';
  $<HTMLTextAreaElement>('tap-text').value = '';
  $('lrclib-results').replaceChildren();
  $<HTMLInputElement>('lrclib-q').value = st.src?.query ?? '';
  tapStatus();
  closeEditor();
}

/** Call every frame with the playback position. */
export function updateLyrics(t: number): void {
  view.update(t, songSeconds());
}

// ---------- editor ----------
function closeEditor(): void {
  $('ly-edit').hidden = true;
  $('ly-edit-btn').setAttribute('aria-expanded', 'false');
}

function selectTab(name: string): void {
  for (const t of document.querySelectorAll<HTMLButtonElement>('#ly-edit [role=tab]')) {
    const on = t.dataset.tab === name;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
  }
  for (const p of document.querySelectorAll<HTMLElement>('#ly-edit [data-panel]')) p.hidden = p.dataset.panel !== name;
  if (name === 'write' && !writing) fillSttSelects();
}

function hitItem(h: LrclibHit): HTMLLIElement {
  const kind = h.syncedLyrics ? 'synced' : h.plainLyrics ? 'plain text' : h.instrumental ? 'instrumental' : 'no lyrics';
  const b = el(
    'button',
    { className: 'hit', type: 'button' },
    el('strong', {}, `${h.artistName} — ${h.trackName}`),
    el('span', { className: 'hint-s' }, ` ${h.albumName ? `${h.albumName} · ` : ''}${formatClock(h.duration)} · ${kind}`),
  );
  b.disabled = !h.syncedLyrics && !h.plainLyrics;
  b.addEventListener('click', () => {
    const text = h.syncedLyrics ?? h.plainLyrics ?? '';
    $<HTMLTextAreaElement>('lrc-text').value = text;
    remember(text, `${h.syncedLyrics ? 'Synced' : 'Plain text, not timed'} · lrclib.net`);
    settingsOn();
  });
  return el('li', {}, b);
}

/** Choosing lyrics by hand while the switch is off should show them, so turn it on. */
function settingsOn(): void {
  if (settings.lyrics === 'off') {
    updateSettings({ lyrics: 'online' });
    $<HTMLInputElement>('ly-on').checked = true;
    document.dispatchEvent(new CustomEvent('bk:settings'));
  }
}

async function doSearch(): Promise<void> {
  const q = $<HTMLInputElement>('lrclib-q').value;
  const list = $('lrclib-results');
  search?.abort();
  search = new AbortController();
  list.replaceChildren(el('li', { className: 'hint-s' }, 'Searching…'));
  try {
    const hits = rankHits(await searchLrclib(q, search.signal), songSeconds()).slice(0, 12);
    list.replaceChildren(...(hits.length ? hits.map(hitItem) : [el('li', { className: 'hint-s' }, 'Nothing found. Try fewer words, or artist + title.')]));
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    list.replaceChildren(el('li', { className: 'hint-s bad' }, err instanceof Error ? err.message : String(err)));
  }
}

// ---------- tap to sync ----------
function tapStatus(): void {
  const s = $('tap-status');
  const t = tap;
  if (!t) {
    s.textContent = '';
  } else {
    s.textContent = t.done ? `All ${t.total} lines stamped. Save keeps the .lrc file.` : `Line ${t.stamped + 1} of ${t.total}: “${t.nextText}”`;
  }
  $<HTMLButtonElement>('tap-tap').disabled = !t || t.done;
  $<HTMLButtonElement>('tap-undo').disabled = !t || t.stamped === 0;
  $<HTMLButtonElement>('tap-save').disabled = !t || t.stamped === 0;
}

export function tapActive(): boolean {
  return tap !== null && !tap.done;
}

export function tapNow(): void {
  if (!tap || tap.done) return;
  tap.tap(player.currentTime);
  view.setLrc({ lines: tap.lines(), meta: {}, offsetMs: 0 });
  tapStatus();
}

export function tapUndo(): void {
  tap?.undo();
  if (tap) view.setLrc({ lines: tap.lines(), meta: {}, offsetMs: 0 });
  tapStatus();
}

function songBase(): string {
  return safeFileName(baseName(st.src?.name ?? 'song'));
}

// ---------- write the lyrics out from the vocals ----------
const sttStatus = (t: string) => ($('stt-status').textContent = t);

/** Back to the resting state of the "Write it out" panel. */
function sttIdle(msg: string): void {
  writing = null;
  $<HTMLButtonElement>('stt-go').disabled = false;
  $('stt-stop').hidden = true;
  $('stt-bar-wrap').hidden = true;
  $<HTMLSelectElement>('stt-lang').disabled = false;
  $<HTMLSelectElement>('stt-model').disabled = false;
  sttStatus(msg);
}

function fillSttSelects(): void {
  const kind = sttKind();
  $<HTMLSelectElement>('stt-lang').replaceChildren(...STT_LANGUAGES.map((l) => new Option(l.label, l.code)));
  $<HTMLSelectElement>('stt-model').replaceChildren(
    ...STT_MODELS.map((m) => {
      const size = formatBytes(m.mb[kind] * 1_000_000);
      return new Option(`${m.label} · ${isSttCached(m.id, kind) ? 'downloaded' : size} · ${m.blurb}`, m.id);
    }),
  );
  $<HTMLSelectElement>('stt-lang').value = isSttLanguage(settings.sttLang) ? settings.sttLang : 'auto';
  $<HTMLSelectElement>('stt-model').value = isSttModel(settings.sttModel) ? settings.sttModel : 'small';
}

function sttError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/out of memory|allocation|memory/i.test(msg)) return 'The speech model ran out of memory. Pick a smaller Quality and try again.';
  if (/webgpu|gpu|adapter|device/i.test(msg)) return 'The GPU could not run the speech model. Set Options → Professional → Run on to CPU and try again.';
  if (/fetch|network|failed to load|http/i.test(msg)) return 'The speech model could not be downloaded. Check the connection and try again.';
  return `Could not write the lyrics out: ${msg}`;
}

async function runWrite(): Promise<void> {
  const result = st.result;
  if (!result || writing) return;
  const model = $<HTMLSelectElement>('stt-model').value;
  const lang = $<HTMLSelectElement>('stt-lang').value;
  if (!isSttModel(model)) return;
  updateSettings({ sttModel: model, sttLang: lang });
  const ac = new AbortController();
  writing = ac;
  written = [];
  $<HTMLButtonElement>('stt-go').disabled = true;
  $('stt-stop').hidden = false;
  $('stt-save').hidden = true;
  $<HTMLSelectElement>('stt-lang').disabled = true;
  $<HTMLSelectElement>('stt-model').disabled = true;
  $('stt-bar-wrap').hidden = false;
  const bar = $('stt-bar');
  bar.style.width = '0%';
  lookup?.abort();
  showCta(false);
  setTag('Writing…');
  view.message('Listening to the vocals…');
  sttStatus('Getting the speech model ready…');
  let heard = '';
  try {
    const lines = await writeLyrics(result.vocals, SAMPLE_RATE, {
      model,
      language: lang,
      signal: ac.signal,
      onProgress: (p) => {
        bar.style.width = `${Math.round(p.fraction * 100)}%`;
        if (p.stage === 'download') {
          sttStatus(
            p.total > 0
              ? `Downloading the speech model: ${formatBytes(p.loaded)} of ${formatBytes(p.total)}${isSttCached(model, sttKind()) ? '' : ' (first time only)'}`
              : 'Getting the speech model ready…',
          );
        } else {
          sttStatus(`Listening${heard ? ` for ${heard}` : ''}… ${formatClock(p.loaded)} of ${formatClock(p.total)} · ${written.length} line${written.length === 1 ? '' : 's'}`);
        }
      },
      onLanguage: (code) => {
        heard = code ? (STT_LANGUAGES.find((l) => l.code === code)?.label ?? code) : '';
      },
      onLines: (ls) => {
        written = ls;
        if (ls.length > 0) view.setLrc({ lines: ls, meta: {}, offsetMs: 0 });
      },
    });
    if (ac.signal.aborted) return;
    written = lines;
    if (lines.length === 0) {
      setTag('Nothing heard');
      view.message('No words were heard in the vocals. Try another Language or Quality, or paste lyrics.');
      sttIdle('No words found. Try another language, or a better Quality.');
      showCta(true);
      return;
    }
    const lrc = toLrc(lines, { ti: baseName(st.src?.name ?? 'song'), length: formatClock(songSeconds()), re: `browser-karaoke · whisper ${sttModelInfo(model).id}` });
    $<HTMLTextAreaElement>('lrc-text').value = lrc;
    remember(lrc, 'Written out from the vocals · may have mistakes');
    settingsOn();
    $('stt-save').hidden = false;
    sttIdle(`Done: ${lines.length} lines${heard ? ` (heard ${heard})` : ''}. Speech recognition makes mistakes, so read it through. You can fix it under “Paste or load”.`);
    fillSttSelects();
  } catch (err) {
    if (ac.signal.aborted || (err as Error).name === 'AbortError') {
      sttIdle('Stopped.');
      setTag(written.length > 0 ? 'Partly written' : 'Stopped');
      if (written.length === 0) {
        view.message('Stopped. Press Edit → Write it out to try again.');
        showCta(true);
      }
      return;
    }
    console.error(err);
    sttIdle(sttError(err));
    setTag('Failed');
    view.message('The lyrics could not be written out. Press Edit → Write it out for details.');
    showCta(true);
  }
}

export function initLyricsCard(): void {
  view.onSeek = (t) => void player.seek(t);
  $('ly-on').addEventListener('change', (e) => {
    updateSettings({ lyrics: (e.target as HTMLInputElement).checked ? 'online' : 'off' });
    document.dispatchEvent(new CustomEvent('bk:settings'));
    refreshLyrics();
  });

  $('ly-edit-btn').addEventListener('click', () => {
    const open = $('ly-edit').hidden;
    $('ly-edit').hidden = !open;
    $('ly-edit-btn').setAttribute('aria-expanded', String(open));
    if (open) $<HTMLInputElement>('lrclib-q').focus();
  });
  for (const t of document.querySelectorAll<HTMLButtonElement>('#ly-edit [role=tab]')) {
    t.addEventListener('click', () => selectTab(t.dataset.tab ?? 'search'));
  }
  selectTab('search');

  fillSttSelects();
  $('ly-write').addEventListener('click', () => {
    $('ly-edit').hidden = false;
    $('ly-edit-btn').setAttribute('aria-expanded', 'true');
    selectTab('write');
    $('stt-go').focus();
  });
  $<HTMLSelectElement>('stt-lang').addEventListener('change', (e) => updateSettings({ sttLang: (e.target as HTMLSelectElement).value }));
  $<HTMLSelectElement>('stt-model').addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (isSttModel(v)) updateSettings({ sttModel: v });
  });
  $('stt-go').addEventListener('click', () => void runWrite());
  $('stt-stop').addEventListener('click', () => writing?.abort());
  $('stt-save').addEventListener('click', () => {
    if (written.length === 0) return;
    downloadData(toLrc(written, { ti: baseName(st.src?.name ?? 'song'), length: formatClock(songSeconds()), re: 'browser-karaoke · written out' }), `${songBase()}.lrc`, 'text/plain');
  });

  $('lrclib-go').addEventListener('click', () => void doSearch());
  $<HTMLInputElement>('lrclib-q').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void doSearch();
    }
  });

  $('lrc-apply').addEventListener('click', () => {
    const text = $<HTMLTextAreaElement>('lrc-text').value;
    if (text.trim() === '') return;
    remember(text, 'Your lyrics');
    settingsOn();
  });
  $<HTMLInputElement>('lrc-file').addEventListener('change', async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const text = await f.text();
    $<HTMLTextAreaElement>('lrc-text').value = text;
    remember(text, 'Your lyrics');
    settingsOn();
  });

  const nudge = (d: number) => ($('nudge').textContent = `${view.adjustNudge(d).toFixed(1)} s`);
  $('nudge-minus').addEventListener('click', () => nudge(-0.1));
  $('nudge-plus').addEventListener('click', () => nudge(0.1));

  const wrap = $('lyrics-wrap');
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void wrap.requestFullscreen?.().catch(() => wrap.classList.toggle('pseudo-full'));
  };
  $('lyrics-full').addEventListener('click', toggleFull);
  $('lyr-close').addEventListener('click', () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    wrap.classList.remove('pseudo-full');
  });

  $('tap-start').addEventListener('click', () => {
    const lines = plainToLines($<HTMLTextAreaElement>('tap-text').value);
    if (lines.length === 0) {
      $('tap-status').textContent = 'Paste the lyrics first, one line per row.';
      return;
    }
    if (!player.loaded) return;
    tap = new TapSync(lines);
    view.resetNudge();
    $('nudge').textContent = '0.0 s';
    settingsOn();
    void player.seek(0).then(() => (player.playing ? undefined : player.play()));
    tapStatus();
    $('tap-tap').focus();
  });
  $('tap-tap').addEventListener('click', tapNow);
  $('tap-undo').addEventListener('click', tapUndo);
  $('tap-save').addEventListener('click', () => {
    if (!tap) return;
    const text = toLrc(tap.lines(), { ti: baseName(st.src?.name ?? 'song'), length: formatClock(player.duration), re: 'browser-karaoke tap sync' });
    $<HTMLTextAreaElement>('lrc-text').value = text;
    remember(text, 'Your lyrics (tapped)');
    downloadData(text, `${songBase()}.lrc`, 'text/plain');
  });
  tapStatus();
}
