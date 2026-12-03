import './styles.css';
import { SAMPLE_RATE, type ModelType } from 'unblend';
import { MAX_SECONDS, TooLongError, interleavedToBuffer, toAudioBuffer } from './audio/decode';
import { detectEnv, isCached, onMainsPower, requestPersistence } from './engine/env';
import { MODELS, isModelType, modelInfo, resolveInstrumental, resolvePrecision } from './engine/models';
import {
  approxMinutes,
  baseName,
  estimateRemainingMs,
  formatBytes,
  formatClock,
  formatDuration,
  formatLeft,
  guessQueryFromFileName,
  realtimeFactor,
  safeFileName,
} from './lib/format';
import { buildKaraoke, mixWithVocals, type InstrumentalMode, type Stereo } from './lib/mix';
import { DEFAULT_MODEL_ID } from './lib/settings';
import { encodeWav16 } from './lib/wav';
import { zipBlob } from './lib/zip';
import { gainsFor, instrumentList, isMainTrack, splitsInstruments, trackTitle } from './lib/tracks';
import { looksLikeUrl, ytId } from './lib/youtube';
import { BENCH_KEY, benchKey, engine, gpuUnavailable, player, saveJson, settings, shaderF16, st, type Source, type ViewName } from './state';
import { ensureAudio, forgetAudio } from './source';
import { HelperUnavailableError, helperHealth } from './yt/helper';
import { $, ICON, downloadData, toast } from './ui/dom';
import { closeOptions, initOptions, syncOptions } from './ui/options';
import { initCompare, openCompare, refreshCompare } from './ui/compare';
import { transcriber } from './stt/client';
import { sttKind, writeLyrics } from './stt/write';
import { initLyricsCard, refreshLyrics, resetLyrics, restoreLyrics, tapActive, tapNow, tapUndo, updateLyrics } from './ui/lyricsCard';
import { initLibrary, keepFinished, markSaved, refreshLibrary, savedIdOf, setNote } from './ui/library';
import { loadSong } from './library/songs';
import { getRecord, listSongs, purgeExpired, putRecord } from './library/store';

const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|oga|opus|wma|aiff?)$/i;
const VIDEO_EXT = /\.(mp4|m4v|mkv|mov|webm|avi|wmv|flv)$/i;
/** Whole files are read into memory to decode, so very big videos cannot work. */
const MAX_FILE_BYTES = 1.9e9;

// ============================================================ environment

async function initEnv(): Promise<void> {
  const env = await detectEnv();
  st.env = env;
  if (!env.webgpu) {
    const note = $('env-note');
    note.hidden = false;
    note.textContent = 'This browser has no GPU support for this, so processing would run on the CPU, which is much slower. Desktop Chrome or Edge is best.';
  }
  syncOptions();
  await requestPersistence();
  await refreshCached();
}

async function refreshCached(): Promise<void> {
  const urls = MODELS.flatMap((m) => [m.urls.fp16, m.urls.fp32]);
  const hits = await Promise.all(urls.map((u) => isCached(u)));
  st.cached = new Set(urls.filter((_, i) => hits[i]));
  syncOptions();
  refreshCompare();
}

// ============================================================ views

function show(name: ViewName): void {
  st.view = name;
  for (const v of ['add', 'work', 'done'] as const) $(`v-${v}`).hidden = v !== name;
  $('steps').classList.toggle('on', name !== 'add');
  const order: ViewName[] = ['add', 'work', 'done'];
  document.querySelectorAll<HTMLElement>('#steps li').forEach((li) => {
    const i = order.indexOf(li.dataset.s as ViewName);
    const c = order.indexOf(name);
    li.className = i < c ? 'done' : i === c ? 'cur' : '';
  });
  if (name !== 'done') player.pause();
  closeOptions();
  $(`h-${name}`).focus({ preventScroll: true });
  if (name === 'add' && !$('link').hidden) $('link').focus({ preventScroll: true });
}

// ============================================================ 1 · add a song

function setHint(msg: string, kind: '' | 'ok' | 'err' = ''): void {
  const h = $('hint');
  h.textContent = msg;
  h.className = `hint ${kind}`;
}

function wiggle(): void {
  const f = $('field');
  f.classList.remove('bad');
  void f.offsetWidth;
  f.classList.add('bad');
  f.addEventListener('animationend', () => f.classList.remove('bad'), { once: true });
}

function refreshNext(): void {
  $<HTMLButtonElement>('next').disabled = !st.src || st.src.tooLong === true || st.busy !== null;
}

/** Make `src` the chosen source. A different source means new audio and new lyrics. */
function chooseSource(src: Source | null): void {
  if (st.src !== src) {
    st.src = src;
    forgetAudio();
    resetLyrics();
    player.pause();
    player.unloadTracks();
    st.result = null;
    setNote({ kind: 'none' });
  }
  refreshNext();
}

function clearSource(): void {
  chooseSource(null);
  $('chip').hidden = true;
  $('link').hidden = false;
  $<HTMLInputElement>('link').value = '';
  $<HTMLInputElement>('file').value = '';
  setHint('');
}

function showChip(icon: string, name: string, meta: string): void {
  $('chip-ic').innerHTML = icon;
  $('chip-nm').textContent = name;
  $('chip-nm').title = name;
  $('chip-mt').textContent = meta;
  $('chip').hidden = false;
  $('link').hidden = true;
}

function setFile(file: File, extraCount = 0): void {
  const isVideo = file.type.startsWith('video/') || VIDEO_EXT.test(file.name);
  const isAudio = file.type.startsWith('audio/') || AUDIO_EXT.test(file.name);
  if (!isVideo && !isAudio) {
    wiggle();
    setHint('That is not an audio or video file.', 'err');
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    wiggle();
    setHint(`That file is ${formatBytes(file.size)}, too big to open in a browser tab. Cut the video down, or save just its audio, and try again.`, 'err');
    return;
  }
  const src: Source = {
    kind: isVideo ? 'video' : 'file',
    name: file.name,
    size: file.size,
    duration: 0,
    file,
    query: guessQueryFromFileName(file.name),
  };
  chooseSource(src);
  showChip(isVideo ? ICON.film : ICON.music, file.name, formatBytes(file.size));
  setHint((isVideo ? 'Video: the sound is taken out of it first. ' : 'Ready. ') + (extraCount ? `Using the first of ${extraCount + 1} files.` : ''), 'ok');
  // Read the length from the file's metadata, so a too-long file is caught before any work.
  const media = document.createElement(isVideo ? 'video' : 'audio');
  const url = URL.createObjectURL(file);
  media.preload = 'metadata';
  media.onloadedmetadata = () => {
    URL.revokeObjectURL(url);
    if (st.src !== src || !Number.isFinite(media.duration)) return;
    src.duration = media.duration;
    $('chip-mt').textContent = `${formatClock(media.duration)} · ${formatBytes(file.size)}`;
    if (media.duration > MAX_SECONDS) {
      src.tooLong = true;
      setHint(`This is ${formatClock(media.duration)} long. The limit is ${MAX_SECONDS / 60} minutes.`, 'err');
      refreshNext();
    }
  };
  media.onerror = () => URL.revokeObjectURL(url);
  media.src = url;
}

function setLinkText(text: string): void {
  const v = text.trim();
  if (!v) {
    chooseSource(null);
    setHint('');
    return;
  }
  const id = ytId(v);
  if (id) {
    if (st.src?.ytId !== id) chooseSource({ kind: 'youtube', name: 'YouTube video', size: 0, duration: 0, ytId: id, query: '' });
    setHint('YouTube link found. The audio is fetched through the helper on this computer.', 'ok');
    const mine = st.src;
    void helperHealth().then((h) => {
      if (st.src !== mine || st.view !== 'add') return;
      if (h.ok) setHint('YouTube link found, and the helper is running.', 'ok');
      else if (h.reachable) setHint(`YouTube link found, but the helper cannot work yet: ${h.reason ?? 'a tool is missing.'}`, 'err');
      else setHint('YouTube link found, but the helper is not running. Double-click start-youtube-helper.cmd in the project folder, or run “npm run yt-helper”.', 'err');
    });
  } else {
    chooseSource(null);
    if (looksLikeUrl(v)) setHint('Only YouTube links work for now.', 'err');
    else setHint('Paste a YouTube link, or drop a song or video.');
  }
}

$('browse').addEventListener('click', () => $('file').click());
$<HTMLInputElement>('file').addEventListener('change', (e) => {
  const files = (e.target as HTMLInputElement).files;
  if (files?.[0]) setFile(files[0], files.length - 1);
});
$('link').addEventListener('input', (e) => setLinkText((e.target as HTMLInputElement).value));
$('chip-x').addEventListener('click', () => {
  clearSource();
  $('link').focus();
});
$('field').addEventListener('submit', (e) => {
  e.preventDefault();
  if (st.src && !st.src.tooLong) void start();
});

let dragDepth = 0;
const hasPayload = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].some((t) => t === 'Files' || t === 'text/uri-list' || t === 'text/plain');
window.addEventListener('dragenter', (e) => {
  if (st.view !== 'add' || !hasPayload(e)) return;
  e.preventDefault();
  dragDepth++;
  $('field').classList.add('drag');
  setHint('Drop it here', 'ok');
});
window.addEventListener('dragover', (e) => {
  if (st.view === 'add') e.preventDefault();
});
window.addEventListener('dragleave', () => {
  if (st.view !== 'add') return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    $('field').classList.remove('drag');
    if (!st.src) setHint('');
  }
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('field').classList.remove('drag');
  if (st.view !== 'add') return;
  const files = e.dataTransfer?.files;
  if (files && files.length) {
    setFile(files[0], files.length - 1);
    return;
  }
  const txt = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain');
  if (txt) {
    clearSource();
    $<HTMLInputElement>('link').value = txt.split('\n')[0];
    setLinkText(txt.split('\n')[0]);
  }
});
window.addEventListener('paste', (e) => {
  if (st.view !== 'add' || (e.target as HTMLElement).closest('input, textarea')) return;
  const txt = e.clipboardData?.getData('text');
  if (!txt) return;
  clearSource();
  $<HTMLInputElement>('link').value = txt.trim();
  setLinkText(txt);
});

// ============================================================ 2 · process

const STAGE_WEIGHTS = { fetch: [14, 4, 72, 10], fetchCold: [14, 16, 62, 8], local: [6, 4, 80, 10], localCold: [6, 16, 70, 8] };
let weights = STAGE_WEIGHTS.local;

function friendlyError(err: unknown): string {
  if (err instanceof HelperUnavailableError || err instanceof TooLongError) return err.message;
  const msg = err instanceof Error ? err.message : String(err);
  if (/out of memory|OOM|allocation/i.test(msg)) return `The GPU or memory ran out. Try a smaller model, or a shorter song. (${msg})`;
  if (/shader-f16/i.test(msg)) return `This GPU lacks fp16 shaders. In Options → Professional set Number precision to fp32. (${msg})`;
  if (/Failed to fetch|NetworkError|HTTP \d/i.test(msg)) return `Download failed. Check the connection and try again. (${msg})`;
  return msg;
}

/** Move the whole progress display: `stage` is 0–3, `sub` is progress inside it (0–1). */
function paint(stage: number, sub: number, detail = '', eta = ''): void {
  const total = weights.reduce((a, b) => a + b, 0);
  const before = weights.slice(0, stage).reduce((a, b) => a + b, 0);
  const f = Math.min(1, (before + (weights[stage] ?? 0) * Math.max(0, Math.min(1, sub))) / total);
  const pct = Math.round(f * 100);
  $('bar-fill').style.width = `${pct}%`;
  $('bar').setAttribute('aria-valuenow', String(pct));
  $('pct').textContent = `${pct}%`;
  $('eta').textContent = eta;
  document.querySelectorAll<HTMLElement>('#stages li').forEach((li, i) => {
    li.className = i < stage ? 'done' : i === stage ? 'active' : '';
    const det = li.querySelector('.det') as HTMLElement;
    det.textContent = i === stage ? detail : '';
  });
}

function prepareWork(src: Source, m: ReturnType<typeof modelInfo>, shifts: number, cold: boolean): void {
  $('job-nm').textContent = src.name;
  $('job-mt').textContent =
    src.kind === 'youtube'
      ? `youtube.com/watch?v=${src.ytId}`
      : [src.kind === 'video' ? 'Video' : 'Audio', src.duration ? formatClock(src.duration) : '', src.size ? formatBytes(src.size) : ''].filter(Boolean).join(' · ');
  const th = $('thumb');
  if (src.kind === 'youtube') {
    th.innerHTML = ICON.yt;
    const img = new Image();
    img.alt = '';
    img.crossOrigin = 'anonymous'; // the page is cross-origin isolated, so the image must opt in
    img.onload = () => {
      if (st.src === src) th.replaceChildren(img);
    };
    img.src = `https://i.ytimg.com/vi/${src.ytId}/mqdefault.jpg`;
  } else {
    th.innerHTML = src.kind === 'video' ? ICON.film : ICON.music;
  }
  const first = { file: 'Reading the audio', video: 'Taking the sound out of the video', youtube: 'Getting the audio from YouTube' }[src.kind];
  const names = [
    first,
    cold ? `Getting the model (${m.label}, first time only)` : `Loading the model (${m.label})`,
    shifts > 1 ? `Removing the vocals (${shifts} passes)` : 'Removing the vocals',
    'Making your files',
  ];
  $('stages').innerHTML = names.map((t) => `<li><span class="dot">${ICON.check}</span><span>${t}</span><span class="det"></span></li>`).join('');
  weights = src.kind === 'youtube' ? (cold ? STAGE_WEIGHTS.fetchCold : STAGE_WEIGHTS.fetch) : cold ? STAGE_WEIGHTS.localCold : STAGE_WEIGHTS.local;
  paint(0, 0, '');
}

async function start(): Promise<void> {
  const src = st.src;
  if (!src || st.busy) return;
  const run = { ...settings }; // the run keeps these even if Options change meanwhile
  const m = modelInfo(run.model as ModelType);
  if (m.webgpuRequired && gpuUnavailable()) {
    wiggle();
    setHint(`${m.label} needs a GPU (WebGPU), which is not available here. Pick another model in Options.`, 'err');
    return;
  }
  const precision = resolvePrecision(run.precision, m, shaderF16());
  const cold = !st.cached.has(m.urls[precision]);

  // Free the last result first: a long song's tracks are hundreds of MB.
  player.pause();
  player.unloadTracks();
  st.result = null;
  setNote({ kind: 'none' });

  const ac = new AbortController();
  st.busy = ac;
  refreshNext();
  prepareWork(src, m, run.shifts, cold);
  show('work');
  try {
    const audio = await ensureAudio(ac.signal, (text, frac) => paint(0, frac ?? 0, text));
    $('job-mt').textContent = [src.kind === 'youtube' ? `youtube.com/watch?v=${src.ytId}` : '', formatClock(audio.duration)].filter(Boolean).join(' · ') || formatClock(audio.duration);
    $('job-nm').textContent = src.name;

    let dlT0 = 0;
    const timings = await engine.load(
      { model: m.id, precision, backend: run.backend },
      (e) => {
        if (e.phase === 'download') {
          if (dlT0 === 0) dlT0 = performance.now();
          const frac = e.total > 0 ? e.loaded / e.total : 0;
          const secs = (performance.now() - dlT0) / 1000;
          const speed = secs > 0.5 ? e.loaded / secs : 0;
          const left = speed > 0 && e.source !== 'cache' ? formatLeft(((e.total - e.loaded) / speed) * 1000) : '';
          paint(1, frac * 0.9, e.source === 'cache' ? 'Reading from the cache' : `${formatBytes(e.loaded)} of ${formatBytes(e.total)}`, left);
        } else {
          paint(1, 0.93, 'Preparing for your ' + (run.backend === 'wasm' ? 'CPU' : 'GPU'));
        }
      },
      ac.signal,
    );
    const backend = engine.loaded?.backend ?? 'wasm';

    const tSep = performance.now();
    paint(2, 0, 'starting');
    const res = await engine.separate(audio, {
      shifts: run.shifts,
      signal: ac.signal,
      onEvent: (e) => {
        const left = estimateRemainingMs(performance.now() - tSep, e.fraction);
        paint(2, e.fraction, `segment ${e.segIdx} of ${e.totalSegs}`, left === null ? 'estimating the time…' : formatLeft(left));
      },
    });
    const wallMs = performance.now() - tSep;
    ac.signal.throwIfAborted();

    paint(3, 0.1, '');
    await new Promise((r) => requestAnimationFrame(() => r(null))); // let the stage paint before the heavy loop
    const method = resolveInstrumental(run.method, m);
    const mix = [0, 1].map((c) => audio.getChannelData(Math.min(c, audio.numberOfChannels - 1)));
    const k = buildKaraoke(res.stems, mix, method);
    const instBuf = toAudioBuffer(k.instrumental);
    const vocBuf = toAudioBuffer(k.vocals);
    const tracks: Record<string, AudioBuffer> = { original: audio, inst: instBuf, vocals: vocBuf };
    const stems: Record<string, Stereo> = {};
    if (run.stems && splitsInstruments(m.stems)) {
      for (const name of instrumentList(m.stems)) {
        const raw = res.stems[name];
        if (!raw) continue;
        const b = interleavedToBuffer(raw);
        tracks[name] = b;
        stems[name] = [b.getChannelData(0), b.getChannelData(1)];
      }
    }
    st.result = {
      model: m.id,
      precision,
      backend,
      method,
      shifts: run.shifts,
      vlevel: run.vlevel,
      level: run.level,
      offerVocals: run.vocals,
      wallMs,
      loadMs: timings.totalMs,
      songSeconds: audio.duration,
      // The AudioBuffers hold the only copy of the audio (saves ~200 MB per stereo track on a 10-minute song).
      instrumental: [instBuf.getChannelData(0), instBuf.getChannelData(1)],
      vocals: [vocBuf.getChannelData(0), vocBuf.getChannelData(1)],
      stems,
    };
    player.load(tracks);

    // Remember the measured speed so Options can show real numbers for this device.
    const key = benchKey(m.id, precision);
    if (!st.bench[key] || st.bench[key].state !== 'done') {
      st.bench[key] = {
        model: m.id,
        precision,
        backendUsed: backend,
        rtf: realtimeFactor(audio.duration, wallMs / run.shifts),
        state: 'done',
        date: new Date().toISOString(),
        onMains: await onMainsPower(),
      };
      saveJson(BENCH_KEY, st.bench);
    }
    paint(3, 1, '');
    showDone();
    // Keep it for a day in this browser (src/ui/library.ts). It saves in the background.
    if (run.keepSongs && st.result) void keepFinished(src, audio, st.result);
  } catch (err) {
    st.result = null;
    player.unloadTracks();
    show('add');
    if (ac.signal.aborted || (err as Error).name === 'AbortError') {
      setHint('Cancelled. Your file is still here. Press Next to try again.');
    } else {
      console.error(err);
      wiggle();
      setHint(friendlyError(err), 'err');
      if (err instanceof TooLongError && st.src) {
        st.src.tooLong = true;
      }
    }
  } finally {
    st.busy = null;
    refreshNext();
    void refreshCached();
  }
}

$('cancel').addEventListener('click', () => st.busy?.abort());

// ============================================================ 3 · done

const curTrack = (): string => document.querySelector<HTMLInputElement>('input[name=track]:checked')?.value ?? 'karaoke';

function applyTrack(): void {
  const r = st.result;
  const t = curTrack();
  const vl = r?.vlevel ?? 0;
  $('lbl-karaoke').textContent = vl > 0 ? `Karaoke · vocals at ${vl}%` : 'Karaoke · no vocals';
  $('p-now').textContent = trackTitle(t, vl);
  $('mixrow').hidden = t !== 'mix';
  player.setGains(gainsFor(t, { karaokeVocals: vl / 100, mixVocals: Number($<HTMLInputElement>('mixv').value) / 100 }));
}

function renderInstruments(): void {
  const names = st.result ? instrumentList(Object.keys(st.result.stems)) : [];
  $('inst-row').hidden = !(names.length > 0 && settings.level === 'pro');
  const box = $('inst-chips');
  if (box.dataset.key !== names.join()) {
    box.dataset.key = names.join();
    box.innerHTML = names.map((k) => `<label><input type="radio" name="track" value="${k}">${k[0].toUpperCase()}${k.slice(1)}</label>`).join('');
  }
  // Back in Simple while an instrument was selected: fall back to the karaoke track.
  if (names.length > 0 && settings.level !== 'pro' && !isMainTrack(curTrack())) {
    document.querySelector<HTMLInputElement>('input[name=track][value=karaoke]')!.checked = true;
  }
  applyTrack();
}

function showDone(): void {
  const r = st.result;
  const src = st.src;
  if (!r || !src) return;
  const m = modelInfo(r.model);
  $('done-nm').textContent = baseName(src.name);
  const wavBytes = 44 + r.instrumental[0].length * 4;
  $('sz-kar').textContent = `${r.vlevel > 0 ? `Vocals at ${r.vlevel}%` : 'No vocals'} · WAV · ${formatBytes(wavBytes)}`;
  $('sz-voc').textContent = `Singer only · WAV · ${formatBytes(wavBytes)}`;
  $('row-voc').hidden = !r.offerVocals;
  const stemNames = instrumentList(Object.keys(r.stems));
  $('row-stems').hidden = stemNames.length === 0;
  $('sz-stems').textContent = `${stemNames.map((n) => n[0].toUpperCase() + n.slice(1)).join(', ')} · WAV files in one zip · ${formatBytes(wavBytes * stemNames.length)}`;
  const quality = { 1: 'Normal', 2: 'Better', 4: 'Best' }[r.shifts] ?? `${r.shifts} passes`;
  $('made').textContent =
    `Made with ${m.label} · ${quality} quality · ${formatDuration(r.wallMs)}` +
    (r.level === 'pro' ? ` · ${r.backend === 'webgpu' ? 'GPU' : 'CPU'} · ${r.precision}` : '');
  document.querySelector<HTMLInputElement>('input[name=track][value=karaoke]')!.checked = true;
  $('inst-chips').dataset.key = '';
  $('t-dur').textContent = formatClock(player.duration);
  $<HTMLInputElement>('seek').value = '0';
  $('t-cur').textContent = '0:00';
  syncPlayButtons();
  renderInstruments();
  syncOptions();
  show('done');
  refreshLyrics();
}

document.querySelector('#v-done')!.addEventListener('change', (e) => {
  if ((e.target as HTMLInputElement).name === 'track') applyTrack();
});
$('mixv').addEventListener('input', () => {
  $('mixo').textContent = `${$<HTMLInputElement>('mixv').value}%`;
  if (curTrack() === 'mix') applyTrack();
});

function syncPlayButtons(): void {
  const pl = player.playing;
  $('ic-play').hidden = pl;
  $('ic-pause').hidden = !pl;
  $('play').setAttribute('aria-label', pl ? 'Pause' : 'Play');
}

async function togglePlay(): Promise<void> {
  if (!player.loaded) return;
  await player.toggle();
  syncPlayButtons();
}
$('play').addEventListener('click', () => void togglePlay());
player.onEnded = () => syncPlayButtons();

let seeking = false;
const seekBar = $<HTMLInputElement>('seek');
seekBar.addEventListener('input', () => {
  seeking = true;
  $('t-cur').textContent = formatClock((Number(seekBar.value) / 1000) * player.duration);
});
seekBar.addEventListener('change', () => {
  seeking = false;
  void player.seek((Number(seekBar.value) / 1000) * player.duration);
});

function tick(): void {
  if (st.view === 'done' && player.loaded) {
    const t = player.currentTime;
    if (!seeking) {
      $('t-cur').textContent = formatClock(t);
      seekBar.value = String(player.duration > 0 ? Math.round((t / player.duration) * 1000) : 0);
    }
    updateLyrics(t);
    syncPlayButtons();
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---- downloads
function fileBase(): string {
  return safeFileName(baseName(st.src?.name ?? 'song'));
}
function karaokeStereo(): Stereo {
  const r = st.result as NonNullable<typeof st.result>;
  return r.vlevel > 0 ? mixWithVocals(r.instrumental, r.vocals, r.vlevel / 100) : r.instrumental;
}
document.querySelectorAll<HTMLButtonElement>('[data-dl]').forEach((b) =>
  b.addEventListener('click', () => {
    const r = st.result;
    if (!r) return;
    const base = fileBase();
    switch (b.dataset.dl) {
      case 'karaoke':
        downloadData(encodeWav16(karaokeStereo(), SAMPLE_RATE), `${base} (karaoke).wav`, 'audio/wav');
        break;
      case 'vocals':
        downloadData(encodeWav16(r.vocals, SAMPLE_RATE), `${base} (vocals).wav`, 'audio/wav');
        break;
      case 'instruments': {
        const files = instrumentList(Object.keys(r.stems)).map((n) => ({ name: `${base} (${n}).wav`, data: new Uint8Array(encodeWav16(r.stems[n], SAMPLE_RATE)) }));
        if (files.length) downloadData(zipBlob(files), `${base} (instruments).zip`, 'application/zip');
        break;
      }
    }
  }),
);
$('save-mix').addEventListener('click', () => {
  const r = st.result;
  if (!r) return;
  const g = Number($<HTMLInputElement>('mixv').value) / 100;
  downloadData(encodeWav16(mixWithVocals(r.instrumental, r.vocals, g), SAMPLE_RATE), `${fileBase()} (vocals ${Math.round(g * 100)}%).wav`, 'audio/wav');
});

$('redo').addEventListener('click', () => void start());
$('restart').addEventListener('click', () => {
  player.pause();
  clearSource();
  show('add');
  setHint('Audio or video file, or a YouTube link');
  void refreshLibrary();
});

// ============================================================ saved songs (1 day)

/** Bring a song back from the library: its tracks, run details and lyrics, without separating again. */
async function openSaved(id: string): Promise<void> {
  if (st.busy) {
    toast('Wait for the current job to finish first.');
    return;
  }
  st.busy = new AbortController(); // keeps Next and a second Open from starting meanwhile
  refreshNext();
  setHint('Opening your saved song…');
  try {
    const { rec, tracks } = await loadSong(id); // everything that can fail happens before any state changes
    const src: Source = { kind: rec.kind, name: rec.name, size: 0, duration: rec.duration, ytId: rec.ytId, query: rec.query };
    clearSource();
    chooseSource(src);
    // The add page shows it as the chosen song, so a cancelled Redo still has something to Next.
    showChip(rec.kind === 'youtube' ? ICON.yt : rec.kind === 'video' ? ICON.film : ICON.music, rec.name, `${formatClock(rec.duration)} · saved`);
    markSaved(src, rec.id);
    st.audio = tracks.original; // Redo separates this again without needing the file
    st.audioFor = src;
    const stereo = (name: string): Stereo => {
      const b = tracks[name];
      return [b.getChannelData(0), b.getChannelData(Math.min(1, b.numberOfChannels - 1))];
    };
    const stems: Record<string, Stereo> = {};
    for (const name of rec.tracks) if (!['original', 'inst', 'vocals'].includes(name)) stems[name] = stereo(name);
    const r = rec.run;
    st.result = {
      model: isModelType(r.model) ? r.model : (DEFAULT_MODEL_ID as ModelType),
      precision: r.precision === 'fp16' ? 'fp16' : 'fp32',
      backend: r.backend,
      method: r.method as InstrumentalMode,
      shifts: r.shifts,
      vlevel: r.vlevel,
      level: r.level,
      offerVocals: r.offerVocals,
      wallMs: r.wallMs,
      loadMs: r.loadMs,
      songSeconds: r.songSeconds,
      instrumental: stereo('inst'),
      vocals: stereo('vocals'),
      stems,
    };
    restoreLyrics(rec.lyrics);
    player.load(tracks);
    showDone();
    setNote({ kind: 'saved', rec });
  } catch (err) {
    console.error(err);
    setHint(err instanceof Error ? err.message : 'That saved song could not be opened.', 'err');
    void refreshLibrary();
  } finally {
    st.busy = null;
    refreshNext();
  }
}

// ============================================================ keyboard

document.addEventListener('keydown', (e) => {
  if (st.view !== 'done') return;
  const target = e.target as HTMLElement;
  if (target.closest('input[type=text], input[type=search], input[type=number], textarea, select, dialog')) return;
  if (target.matches('input[type=range]') && e.code.startsWith('Arrow')) return;
  if (e.code === 'Space') {
    if (target.closest('button, [role=tab], label')) return; // let a focused control use Space itself
    e.preventDefault();
    if (tapActive() && player.playing) tapNow();
    else void togglePlay();
  } else if (e.code === 'Backspace' && tapActive()) {
    e.preventDefault();
    tapUndo();
  } else if (e.code === 'ArrowLeft' && player.loaded) {
    void player.seek(player.currentTime - 5);
  } else if (e.code === 'ArrowRight' && player.loaded) {
    void player.seek(player.currentTime + 5);
  }
});

// ============================================================ boot

initOptions({
  onChange: () => {
    if (st.view === 'done') renderInstruments();
  },
  onLyricsToggle: () => {
    if (st.view === 'done') refreshLyrics();
  },
  onCompare: () => openCompare(),
  onModelsCleared: () => void refreshCached(),
});
initCompare({ onModelsChanged: () => void refreshCached(), onUse: () => syncOptions() });
initLyricsCard();
initLibrary({ onOpen: (id) => void openSaved(id) });

const eq = $('eq');
for (let i = 0; i < 64; i++) {
  const b = document.createElement('i');
  b.style.setProperty('--h', (0.25 + Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23)) * 0.75).toFixed(2));
  b.style.animationDelay = `${(-(i * 0.17) % 1.8).toFixed(2)}s`;
  b.style.animationDuration = `${(1.2 + (i % 5) * 0.25).toFixed(2)}s`;
  eq.appendChild(b);
}
// The field's hint has to fit its width, and on a touch screen nobody drops files.
const narrow = matchMedia('(max-width: 560px)');
const tiny = matchMedia('(max-width: 380px)');
const touch = matchMedia('(pointer: coarse)');
const setPlaceholder = () => {
  $<HTMLInputElement>('link').placeholder = tiny.matches
    ? 'Song or YouTube link'
    : narrow.matches
      ? touch.matches
        ? 'Pick a song or paste a link'
        : 'Drop a song or paste a link'
      : 'Drop a song or video here, or paste a YouTube link';
};
for (const mq of [narrow, tiny, touch]) mq.addEventListener('change', setPlaceholder);
setPlaceholder();

show('add');
setHint('Audio or video file, or a YouTube link');
void initEnv();

// Debug / test hook.
(window as unknown as Record<string, unknown>).__karaoke = {
  state: st,
  settings,
  engine,
  player,
  maxSeconds: MAX_SECONDS,
  encodeWav16,
  approxMinutes,
  stt: { writeLyrics, transcriber, sttKind },
  library: {
    list: listSongs,
    purge: purgeExpired,
    refresh: refreshLibrary,
    /** The id the current song is saved under, if it is. */
    currentId: () => savedIdOf(st.src),
    /** Pretend `ms` more time has passed for one song (its day runs out sooner). */
    async age(id: string, ms: number): Promise<void> {
      const rec = await getRecord(id);
      if (rec) await putRecord({ ...rec, createdAt: rec.createdAt - ms, expiresAt: rec.expiresAt - ms });
    },
  },
  get result() {
    return st.result;
  },
};
