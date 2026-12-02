import './styles.css';
import { clearModelCache, type ModelType } from 'unblend';
import { decodeFile, sliceBuffer, toAudioBuffer, MAX_SECONDS } from './audio/decode';
import { KaraokePlayer } from './audio/player';
import { Engine } from './engine/runner';
import {
  DEFAULT_MODEL,
  MODELS,
  isModelType,
  modelInfo,
  resolveInstrumental,
  resolvePrecision,
  type BackendChoice,
  type InstrumentalChoice,
  type Precision,
  type PrecisionChoice,
} from './engine/models';
import { detectEnv, isCached, onMainsPower, requestPersistence, storageEstimate, type EnvInfo } from './engine/env';
import { runBenchmark, toSaved, type BenchRow, type SavedBench } from './bench/bench';
import { encodeWav16 } from './lib/wav';
import { buildKaraoke, mixWithVocals, peak, type InstrumentalMode, type Stereo } from './lib/mix';
import { looksLikeLrc, parseLrc, plainToLines, toLrc } from './lib/lrc';
import {
  baseName,
  estimateRemainingMs,
  formatBytes,
  formatClock,
  formatDuration,
  guessQueryFromFileName,
  realtimeFactor,
} from './lib/format';
import { LyricsView } from './lyrics/view';
import { TapSync } from './lyrics/tapsync';
import { rankHits, searchLrclib, type LrclibHit } from './lyrics/lrclib';

// ---------- DOM helpers ----------
function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
}
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

// ---------- persistence (per-browser conveniences only) ----------
const SETTINGS_KEY = 'bk.settings.v1';
const BENCH_KEY = 'bk.bench.v1';
interface Settings {
  model: ModelType;
  precision: PrecisionChoice;
  backend: BackendChoice;
  shifts: number;
  instMode: InstrumentalChoice;
}
function loadJson<T>(key: string): T | null {
  try {
    const s = localStorage.getItem(key);
    return s ? (JSON.parse(s) as T) : null;
  } catch {
    return null;
  }
}
function saveJson(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable: ignore */
  }
}

// ---------- state ----------
interface KaraokeResult {
  instrumental: Stereo;
  vocals: Stereo;
  model: ModelType;
  precision: Precision;
  backend: 'webgpu' | 'wasm';
  wallMs: number;
  loadMs: number;
  songSeconds: number;
  instMode: InstrumentalMode;
}

const saved = loadJson<Partial<Settings>>(SETTINGS_KEY) ?? {};
const state = {
  env: null as EnvInfo | null,
  file: null as File | null,
  song: null as AudioBuffer | null,
  model: isModelType(saved.model) ? saved.model : DEFAULT_MODEL,
  precision: (['auto', 'fp16', 'fp32'].includes(saved.precision as string) ? saved.precision : 'auto') as PrecisionChoice,
  backend: (['auto', 'webgpu', 'wasm'].includes(saved.backend as string) ? saved.backend : 'auto') as BackendChoice,
  shifts: [1, 2, 4].includes(saved.shifts as number) ? (saved.shifts as number) : 1,
  instMode: (['auto', 'stems', 'subtract'].includes(saved.instMode as string) ? saved.instMode : 'auto') as InstrumentalChoice,
  busy: null as AbortController | null,
  result: null as KaraokeResult | null,
  cached: new Set<string>(),
  bench: loadJson<Record<string, SavedBench>>(BENCH_KEY) ?? {},
  benchRows: [] as BenchRow[],
  tap: null as TapSync | null,
  /** One-off message shown next to the Make button until the next action. */
  notice: null as string | null,
};

const engine = new Engine();
const player = new KaraokePlayer();
const preview = new KaraokePlayer();
const lyrics = new LyricsView($('lyrics'));
lyrics.clear('No lyrics yet. Load a .lrc file, paste lyrics, or search online.');

function persistSettings(): void {
  saveJson(SETTINGS_KEY, {
    model: state.model,
    precision: state.precision,
    backend: state.backend,
    shifts: state.shifts,
    instMode: state.instMode,
  } satisfies Settings);
}

function shaderF16(): boolean {
  return state.env?.shaderF16 ?? false;
}

// ---------- environment ----------
async function initEnv(): Promise<void> {
  const env = await detectEnv();
  state.env = env;
  const parts: string[] = [];
  if (env.webgpu) {
    parts.push(`<span class="ok">GPU ready</span>${env.adapter ? ` · ${escapeHtml(env.adapter)}` : ''}`);
    parts.push(env.shaderF16 ? 'fp16 shaders ✓' : 'no fp16 shaders');
  } else {
    parts.push('<span class="warn">No WebGPU — CPU only (slow)</span>');
  }
  parts.push(env.isolated ? `CPU threads ✓ (${env.cores})` : 'CPU single-thread');
  $('env').innerHTML = parts.join(' · ');
  await requestPersistence();
  await refreshCached();
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

async function refreshCached(): Promise<void> {
  const urls = MODELS.flatMap((m) => [m.urls.fp16, m.urls.fp32]);
  const hits = await Promise.all(urls.map((u) => isCached(u)));
  state.cached = new Set(urls.filter((_, i) => hits[i]));
  const est = await storageEstimate();
  $('storage').textContent = est ? `Browser storage used: ${formatBytes(est.usage)} of ${formatBytes(est.quota)}` : '';
  renderModels();
  renderBenchChecks();
}

// ---------- model picker ----------
function benchKey(model: ModelType, precision: Precision): string {
  return `${model}|${precision}`;
}

function renderModels(): void {
  const box = $('models');
  box.replaceChildren(
    ...MODELS.map((m) => {
      const precision = resolvePrecision(state.precision, m, shaderF16());
      const cached = state.cached.has(m.urls[precision]);
      const noGpu = state.env !== null && !state.env.webgpu;
      const blocked = m.webgpuRequired && (noGpu || state.backend === 'wasm');
      const measured = state.bench[benchKey(m.id, precision)];
      const input = el('input', { type: 'radio', name: 'model', value: m.id, checked: state.model === m.id, disabled: blocked });
      input.addEventListener('change', () => {
        state.model = m.id;
        state.notice = null;
        persistSettings();
        renderModels();
      });
      const badges = el('span', { className: 'badges' });
      badges.append(el('span', { className: 'badge' }, `${formatBytes(m.bytes[precision])} ${precision}`));
      badges.append(el('span', { className: 'badge' }, `${m.stems.length === 2 ? 'vocals + music' : `${m.stems.length} stems`}`));
      if (cached) badges.append(el('span', { className: 'badge ok' }, 'downloaded'));
      if (m.webgpuRequired) badges.append(el('span', { className: 'badge' }, 'GPU only'));
      if (measured?.state === 'done' && measured.rtf) {
        badges.append(
          el(
            'span',
            { className: 'badge speed', title: `Measured ${measured.date?.slice(0, 10) ?? ''} on ${measured.backendUsed ?? '?'}` },
            `${speedText(measured.rtf)}${measured.onMains === false ? ' (battery)' : ''}`,
          ),
        );
      } else if (measured?.state === 'failed') {
        badges.append(el('span', { className: 'badge bad', title: measured.error ?? '' }, 'failed in test'));
      }
      const label = el(
        'label',
        { className: `model${state.model === m.id ? ' selected' : ''}${blocked ? ' disabled' : ''}` },
        input,
        el('span', { className: 'model-body' }, el('strong', {}, m.label), el('span', { className: 'muted small' }, m.blurb), badges),
      );
      if (blocked) label.title = 'Needs WebGPU';
      return label;
    }),
  );
  updateGo();
}

/** rtf = seconds of audio per second of work. ≥1: faster than playback; <1: takes longer than the song. */
function speedText(rtf: number): string {
  if (!(rtf > 0)) return '—';
  return rtf >= 1 ? `${rtf.toFixed(1)}× faster than playback` : `takes ${(1 / rtf).toFixed(1)}× the song’s length`;
}

function updateGo(): void {
  const go = $<HTMLButtonElement>('go');
  const busy = state.busy !== null;
  go.disabled = busy || state.song === null;
  $('go-hint').textContent =
    state.song === null ? 'Choose a song first.' : busy ? '' : (state.notice ?? estimateHint());
  $<HTMLButtonElement>('bench-run').disabled = busy || state.song === null;
  $('bench-hint').textContent = state.song === null ? 'Choose a song first (the test uses a clip of it).' : '';
}

function estimateHint(): string {
  if (!state.song) return '';
  const m = modelInfo(state.model);
  const precision = resolvePrecision(state.precision, m, shaderF16());
  const measured = state.bench[benchKey(m.id, precision)];
  const parts: string[] = [];
  if (!state.cached.has(m.urls[precision])) parts.push(`downloads ${formatBytes(m.bytes[precision])} once`);
  if (measured?.state === 'done' && measured.rtf) {
    parts.push(`about ${formatDuration(((state.song.duration / measured.rtf) * 1000 * state.shifts) | 0)} for this song`);
  }
  return parts.join(' · ');
}

// ---------- song loading ----------
async function loadSong(file: File): Promise<void> {
  hideError();
  const info = $('song-info');
  info.hidden = false;
  info.textContent = `Reading ${file.name}…`;
  try {
    const buf = await decodeFile(file);
    player.unloadTracks();
    preview.unloadTracks();
    state.file = file;
    state.song = buf;
    state.result = null;
    state.notice = null;
    $('player').hidden = true;
    info.replaceChildren(
      el('strong', {}, file.name),
      el('span', { className: 'muted small' }, ` · ${formatClock(buf.duration)} · ${buf.numberOfChannels === 1 ? 'mono' : 'stereo'} · ${formatBytes(file.size)}`),
    );
    const q = $<HTMLInputElement>('lrclib-q');
    q.value = guessQueryFromFileName(file.name);
    const start = $<HTMLInputElement>('bench-start');
    start.max = String(Math.max(0, Math.floor(buf.duration - 5)));
    if (Number(start.value) > buf.duration - 10) start.value = String(Math.max(0, Math.floor(buf.duration / 3)));
  } catch (err) {
    state.song = null;
    state.file = null;
    info.textContent = '';
    info.hidden = true;
    showError(err);
  }
  updateGo();
}

$<HTMLInputElement>('file').addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) void loadSong(f);
});
const drop = $('drop');
drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer?.files?.[0];
  if (f) void loadSong(f);
});

// ---------- progress ----------
let progTimer: number | undefined;
function showProgress(title: string): void {
  $('progress').hidden = false;
  $('prog-title').textContent = title;
  setBar(0, false);
  $('prog-detail').textContent = '';
}
function setBar(fraction: number, indeterminate: boolean): void {
  $('prog-bar-wrap').classList.toggle('indeterminate', indeterminate);
  $('prog-bar').style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 1000) / 10}%`;
}
function hideProgress(): void {
  $('progress').hidden = true;
  if (progTimer !== undefined) clearInterval(progTimer);
  progTimer = undefined;
}

function showError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  $('error').hidden = false;
  $('error-text').textContent = friendlyError(msg);
}
function hideError(): void {
  $('error').hidden = true;
}
$('error-close').addEventListener('click', hideError);

function friendlyError(msg: string): string {
  if (/out of memory|OOM|allocation/i.test(msg)) return `The GPU ran out of memory. Try a smaller model, or “CPU”. (${msg})`;
  if (/shader-f16/i.test(msg)) return `This GPU lacks fp16 shaders. Set Precision to fp32 in Advanced settings. (${msg})`;
  if (/Failed to fetch|NetworkError|HTTP \d/i.test(msg)) return `Model download failed. Check the connection and try again. (${msg})`;
  return msg;
}

// ---------- make karaoke ----------
async function makeKaraoke(): Promise<void> {
  const song = state.song;
  if (!song || state.busy) return;
  hideError();
  player.pause();
  preview.pause();
  const ac = new AbortController();
  state.busy = ac;
  state.notice = null;
  updateGo();
  const m = modelInfo(state.model);
  const precision = resolvePrecision(state.precision, m, shaderF16());
  showProgress(`Loading ${m.label}`);
  const tStart = performance.now();
  let dlT0 = 0;
  try {
    const timings = await engine.load({ model: m.id, precision, backend: state.backend }, (e) => {
      if (e.phase === 'download') {
        if (dlT0 === 0) dlT0 = performance.now();
        const frac = e.total > 0 ? e.loaded / e.total : 0;
        setBar(frac, false);
        const secs = (performance.now() - dlT0) / 1000;
        const speed = secs > 0.5 ? e.loaded / secs : 0;
        const left = speed > 0 ? ((e.total - e.loaded) / speed) * 1000 : NaN;
        $('prog-title').textContent = e.source === 'cache' ? `Reading ${m.label} from cache` : `Downloading ${m.label}`;
        $('prog-detail').textContent =
          `${formatBytes(e.loaded)} of ${formatBytes(e.total)}` +
          (e.source !== 'cache' && speed > 0 ? ` · ${formatBytes(speed)}/s · about ${formatDuration(left)} left` : '');
      } else {
        $('prog-title').textContent = `Preparing ${m.label} for your ${state.backend === 'wasm' ? 'CPU' : 'GPU'}`;
        $('prog-detail').textContent = 'Compiling the model. No progress signal for this step; usually seconds, can be a minute for big models.';
        setBar(1, true);
      }
    }, ac.signal);
    const backendUsed = engine.loaded?.backend ?? 'wasm';
    $('prog-title').textContent = `Removing vocals with ${m.label} (${backendUsed === 'webgpu' ? 'GPU' : 'CPU'})`;
    setBar(0, false);
    const tSep = performance.now();
    let fraction = 0;
    let segText = '';
    const render = () => {
      const elapsed = performance.now() - tSep;
      const left = estimateRemainingMs(elapsed, fraction);
      const done = fraction * song.duration;
      const rtf = realtimeFactor(done, elapsed);
      $('prog-detail').textContent = [
        segText,
        `elapsed ${formatDuration(elapsed)}`,
        left === null ? 'estimating time left…' : `about ${formatDuration(left)} left`,
        rtf > 0 ? speedText(rtf) : '',
      ]
        .filter(Boolean)
        .join(' · ');
    };
    progTimer = window.setInterval(render, 1000);
    const res = await engine.separate(song, {
      shifts: state.shifts,
      signal: ac.signal,
      onEvent: (e) => {
        fraction = e.fraction;
        segText = `segment ${e.segIdx} of ${e.totalSegs}`;
        setBar(fraction, false);
        render();
      },
    });
    const wallMs = performance.now() - tSep;
    $('prog-title').textContent = 'Finishing';
    const mix = [0, 1].map((c) => song.getChannelData(Math.min(c, song.numberOfChannels - 1)));
    const instMode = resolveInstrumental(state.instMode, m);
    const k = buildKaraoke(res.stems, mix, instMode);
    state.result = {
      instrumental: k.instrumental,
      vocals: k.vocals,
      model: m.id,
      precision,
      backend: backendUsed,
      wallMs,
      loadMs: timings.totalMs,
      songSeconds: song.duration,
      instMode,
    };
    // Remember a measured speed for the model card if none exists yet.
    const key = benchKey(m.id, precision);
    if (!state.bench[key] || state.bench[key].state !== 'done') {
      state.bench[key] = {
        model: m.id,
        precision,
        backendUsed,
        rtf: realtimeFactor(song.duration, wallMs / state.shifts),
        state: 'done',
        date: new Date().toISOString(),
        onMains: await onMainsPower(),
      };
      saveJson(BENCH_KEY, state.bench);
    }
    showResult();
  } catch (err) {
    if (!ac.signal.aborted) {
      console.error(err);
      showError(err);
    }
  } finally {
    hideProgress();
    state.busy = null;
    updateGo();
    if (ac.signal.aborted) {
      state.notice = 'Cancelled.';
      updateGo();
    }
    void refreshCached();
    console.info(`[karaoke] total ${formatDuration(performance.now() - tStart)}`);
  }
}

$('go').addEventListener('click', () => void makeKaraoke());
$('cancel').addEventListener('click', () => state.busy?.abort());

// ---------- player ----------
function showResult(): void {
  const r = state.result;
  if (!r) return;
  const instBuf = toAudioBuffer(r.instrumental);
  const vocBuf = toAudioBuffer(r.vocals);
  // Keep one copy only: point the result at the AudioBuffers' own channel data
  // (≈200 MB saved per stereo track on a 10-minute song).
  r.instrumental = [instBuf.getChannelData(0), instBuf.getChannelData(1)];
  r.vocals = [vocBuf.getChannelData(0), vocBuf.getChannelData(1)];
  player.load(instBuf, vocBuf);
  applyLevels();
  $('player').hidden = false;
  $('dur').textContent = formatClock(player.duration);
  const info = modelInfo(r.model);
  $('result-info').textContent =
    `${info.label} (${r.precision}) on ${r.backend === 'webgpu' ? 'GPU' : 'CPU'} · separated ${formatClock(r.songSeconds)} of audio in ` +
    `${formatDuration(r.wallMs)} (${speedText(realtimeFactor(r.songSeconds, r.wallMs))}).` +
    ` Karaoke track = ${r.instMode === 'subtract' ? 'song minus vocals' : 'sum of instrument stems'}.` +
    ` Vocal peak ${peak(r.vocals).toFixed(2)}. Weights licence: ${info.license}.`;
  $('player').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function pct(id: string): number {
  return Number($<HTMLInputElement>(id).value) / 100;
}
function applyLevels(): void {
  player.setVocalLevel(pct('vocal'));
  player.setInstrumentalLevel(pct('inst'));
  player.setVolume(pct('vol'));
  $('vocal-out').textContent = `${Math.round(pct('vocal') * 100)}%`;
  $('inst-out').textContent = `${Math.round(pct('inst') * 100)}%`;
  $('vol-out').textContent = `${Math.round(pct('vol') * 100)}%`;
}
for (const id of ['vocal', 'inst', 'vol']) $(id).addEventListener('input', applyLevels);

async function togglePlay(): Promise<void> {
  if (!player.loaded) return;
  preview.pause();
  await player.toggle();
}
$('play').addEventListener('click', () => void togglePlay());
$('lyr-play').addEventListener('click', () => void togglePlay());
player.onEnded = () => syncPlayButtons();

let seeking = false;
const seek = $<HTMLInputElement>('seek');
seek.addEventListener('input', () => {
  seeking = true;
  $('time').textContent = formatClock((Number(seek.value) / 1000) * player.duration);
});
seek.addEventListener('change', () => {
  seeking = false;
  void player.seek((Number(seek.value) / 1000) * player.duration);
});

function syncPlayButtons(): void {
  const label = player.playing ? '❚❚' : '▶';
  $('play').textContent = label;
  $('lyr-play').textContent = label;
  $('play').setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
}

function tick(): void {
  if (player.loaded) {
    const t = player.currentTime;
    if (!seeking) {
      $('time').textContent = formatClock(t);
      seek.value = String(player.duration > 0 ? Math.round((t / player.duration) * 1000) : 0);
    }
    lyrics.update(t);
    syncPlayButtons();
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

function download(data: ArrayBuffer | string, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
function songBase(): string {
  return baseName(state.file?.name ?? 'song');
}
$('dl-inst').addEventListener('click', () => {
  const r = state.result;
  if (r) download(encodeWav16(r.instrumental, 44100), `${songBase()} (karaoke).wav`, 'audio/wav');
});
$('dl-voc').addEventListener('click', () => {
  const r = state.result;
  if (r) download(encodeWav16(r.vocals, 44100), `${songBase()} (vocals).wav`, 'audio/wav');
});
$('dl-mix').addEventListener('click', () => {
  const r = state.result;
  if (!r) return;
  const g = pct('vocal');
  const inst = pct('inst');
  const scaled: Stereo = [r.instrumental[0].map((x) => x * inst), r.instrumental[1].map((x) => x * inst)];
  download(encodeWav16(mixWithVocals(scaled, r.vocals, g), 44100), `${songBase()} (vocals ${Math.round(g * 100)}%).wav`, 'audio/wav');
});

// ---------- settings ----------
const precisionSel = $<HTMLSelectElement>('precision');
const backendSel = $<HTMLSelectElement>('backend');
const shiftsSel = $<HTMLSelectElement>('shifts');
precisionSel.value = state.precision;
backendSel.value = state.backend;
shiftsSel.value = String(state.shifts);
precisionSel.addEventListener('change', () => {
  state.precision = precisionSel.value as PrecisionChoice;
  persistSettings();
  renderModels();
  renderBenchChecks();
});
backendSel.addEventListener('change', () => {
  state.backend = backendSel.value as BackendChoice;
  if (state.backend === 'wasm' && modelInfo(state.model).webgpuRequired) state.model = DEFAULT_MODEL;
  persistSettings();
  renderModels();
  renderBenchChecks();
});
shiftsSel.addEventListener('change', () => {
  state.shifts = Number(shiftsSel.value);
  persistSettings();
  updateGo();
});
const instModeSel = $<HTMLSelectElement>('inst-mode');
instModeSel.value = state.instMode;
instModeSel.addEventListener('change', () => {
  state.instMode = instModeSel.value as InstrumentalChoice;
  persistSettings();
});
$('clear-cache').addEventListener('click', async () => {
  if (state.busy) return;
  if (!confirm('Delete all downloaded models from this browser? They will download again when needed.')) return;
  await engine.unload();
  await clearModelCache();
  await refreshCached();
});

// ---------- benchmark ----------
function renderBenchChecks(): void {
  const box = $('bench-models');
  const prev = new Set(
    [...box.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter((c) => c.checked).map((c) => c.value),
  );
  const first = box.childElementCount === 0;
  box.replaceChildren(
    ...MODELS.map((m) => {
      const precision = resolvePrecision(state.precision, m, shaderF16());
      const blocked = m.webgpuRequired && ((state.env !== null && !state.env.webgpu) || state.backend === 'wasm');
      const cb = el('input', {
        type: 'checkbox',
        value: m.id,
        checked: !blocked && (first ? true : prev.has(m.id)),
        disabled: blocked,
      });
      cb.addEventListener('change', updateBenchTotal);
      const cached = state.cached.has(m.urls[precision]);
      return el(
        'label',
        { className: `check${blocked ? ' disabled' : ''}` },
        cb,
        ` ${m.label} `,
        el('span', { className: 'muted small' }, cached ? '(downloaded)' : `(${formatBytes(m.bytes[precision])})`),
      );
    }),
  );
  updateBenchTotal();
}

function chosenBenchModels(): ModelType[] {
  return [...$('bench-models').querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
    .filter((c) => c.checked && !c.disabled)
    .map((c) => c.value as ModelType);
}

function updateBenchTotal(): void {
  const models = chosenBenchModels();
  let dl = 0;
  for (const id of models) {
    const m = modelInfo(id);
    const p = resolvePrecision(state.precision, m, shaderF16());
    if (!state.cached.has(m.urls[p])) dl += m.bytes[p];
  }
  $('bench-total').textContent =
    models.length === 0
      ? 'Pick at least one model.'
      : `${models.length} model${models.length > 1 ? 's' : ''} · ${dl > 0 ? `${formatBytes(dl)} to download first` : 'all downloaded already'}.`;
}

$('bench-open').addEventListener('click', () => {
  $('bench').hidden = false;
  renderBenchChecks();
  renderBenchTable();
  $('bench').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('bench-close').addEventListener('click', () => {
  preview.pause();
  $('bench').hidden = true;
});

async function runBench(): Promise<void> {
  const song = state.song;
  if (!song || state.busy) return;
  const models = chosenBenchModels();
  if (models.length === 0) return;
  hideError();
  player.pause();
  preview.unloadTracks();
  await engine.unload(); // free GPU memory held by the main engine
  const len = Number($<HTMLSelectElement>('bench-len').value);
  let start = Number($<HTMLInputElement>('bench-start').value) || 0;
  if (start + len > song.duration) start = Math.max(0, song.duration - len);
  const clip = sliceBuffer(song, start, len);
  const ac = new AbortController();
  state.busy = ac;
  updateGo();
  showProgress('Testing models');
  const onMains = await onMainsPower();
  const t0 = performance.now();
  try {
    state.benchRows = await runBenchmark({
      clip,
      models,
      precision: state.precision,
      backend: state.backend,
      shifts: state.shifts,
      instrumentalMode: state.instMode,
      shaderF16: shaderF16(),
      onMains,
      signal: ac.signal,
      onUpdate: (rows, i) => {
        state.benchRows = rows;
        const r = rows[i];
        const done = rows.filter((x) => x.state === 'done' || x.state === 'failed' || x.state === 'cancelled').length;
        const sub = r.live ? r.live.fraction : 1;
        setBar((done + (r.state === 'done' || r.state === 'failed' ? 0 : sub)) / rows.length, r.live?.phase === 'Compiling');
        $('prog-title').textContent = `Testing ${modelInfo(r.model).label} (${i + 1} of ${rows.length})`;
        $('prog-detail').textContent = `${r.live?.phase ?? r.state}${r.live && r.live.phase !== 'Compiling' ? ` ${Math.round(r.live.fraction * 100)}%` : ''} · elapsed ${formatDuration(performance.now() - t0)}`;
        scheduleBenchTable();
      },
    });
    for (const r of state.benchRows) {
      if (r.state === 'done' || r.state === 'failed') state.bench[benchKey(r.model, r.precision)] = toSaved(r);
    }
    saveJson(BENCH_KEY, state.bench);
    $('bench-note').textContent =
      `Clip: ${formatClock(start)}–${formatClock(start + clip.duration)} of ${state.file?.name ?? 'song'}. ` +
      `Power: ${onMains === null ? 'unknown' : onMains ? 'plugged in' : 'on battery (laptops can be several times slower on battery)'}. ` +
      'Short clips run a little slower per second than whole songs, so full-song times are usually a bit better than this.';
  } catch (err) {
    showError(err);
  } finally {
    hideProgress();
    state.busy = null;
    updateGo();
    renderBenchTable();
    void refreshCached();
  }
}
$('bench-run').addEventListener('click', () => void runBench());

let benchTablePending = false;
/** Download progress can fire hundreds of times a second; rebuild the table at most once per frame. */
function scheduleBenchTable(): void {
  if (benchTablePending) return;
  benchTablePending = true;
  requestAnimationFrame(() => {
    benchTablePending = false;
    renderBenchTable();
  });
}

function renderBenchTable(): void {
  const tbody = $('bench-table').querySelector('tbody') as HTMLTableSectionElement;
  const rows = state.benchRows;
  if (rows.length === 0) {
    tbody.replaceChildren(el('tr', {}, el('td', { colSpan: 8, className: 'muted small' }, 'No test run yet.')));
    return;
  }
  const best = Math.max(0, ...rows.filter((r) => r.state === 'done').map((r) => r.rtf ?? 0));
  tbody.replaceChildren(
    ...rows.map((r) => {
      const m = modelInfo(r.model);
      const tr = el('tr', { className: r.state });
      const status =
        r.state === 'done'
          ? speedText(r.rtf ?? 0)
          : r.state === 'failed'
            ? `Failed: ${r.error ?? ''}`
            : r.state === 'cancelled'
              ? 'Cancelled'
              : r.live
                ? `${r.live.phase}…`
                : 'Waiting';
      const speedCell = el('td', { className: r.state === 'done' && r.rtf === best ? 'best' : '' }, status);
      const listen = el('td');
      const use = el('td');
      if (r.state === 'done' && r.instrumental && r.vocals) {
        const inst = r.instrumental;
        const voc = r.vocals;
        const b1 = el('button', { className: 'ghost small', textContent: '▶ Karaoke' });
        const b2 = el('button', { className: 'ghost small', textContent: '▶ Vocals' });
        b1.addEventListener('click', () => void playPreview(inst, voc, false));
        b2.addEventListener('click', () => void playPreview(inst, voc, true));
        listen.append(b1, b2);
        const u = el('button', { className: 'small', textContent: 'Use' });
        u.addEventListener('click', () => {
          state.model = r.model;
          if (state.precision !== 'auto') state.precision = r.precision;
          persistSettings();
          renderModels();
          $('step-model').scrollIntoView({ behavior: 'smooth' });
        });
        use.append(u);
      }
      tr.append(
        el('td', {}, el('strong', {}, m.label), el('span', { className: 'muted small' }, ` ${r.precision}`)),
        el('td', {}, r.backendUsed ? (r.backendUsed === 'webgpu' ? 'GPU' : 'CPU') : '—'),
        el('td', {}, r.downloadMs !== undefined ? `${formatDuration(r.downloadMs)}${r.downloadSource === 'cache' ? ' (cache)' : ''}` : '—'),
        el('td', {}, r.compileMs !== undefined ? formatDuration(r.compileMs) : '—'),
        el('td', {}, r.separateMs !== undefined ? formatDuration(r.separateMs) : '—'),
        speedCell,
        listen,
        use,
      );
      return tr;
    }),
  );
}

async function playPreview(inst: Stereo, voc: Stereo, vocalsOnly: boolean): Promise<void> {
  player.pause();
  preview.pause();
  preview.load(toAudioBuffer(inst), toAudioBuffer(voc));
  preview.setInstrumentalLevel(vocalsOnly ? 0 : 1);
  preview.setVocalLevel(vocalsOnly ? 1 : 0);
  preview.setVolume(pct('vol'));
  await preview.play();
}

// ---------- lyrics ----------
lyrics.onSeek = (t) => void player.seek(t);
for (const tab of document.querySelectorAll<HTMLButtonElement>('.tab')) {
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t === tab);
    for (const p of document.querySelectorAll<HTMLElement>('[data-panel]')) p.hidden = p.dataset.panel !== tab.dataset.tab;
  });
}

function showLyricsText(text: string): void {
  if (looksLikeLrc(text)) {
    const lrc = parseLrc(text);
    lyrics.resetNudge();
    lyrics.setLrc(lrc);
    $('nudge').textContent = '0.0 s';
    $<HTMLTextAreaElement>('tap-text').value = lrc.lines.map((l) => l.text).filter(Boolean).join('\n');
  } else {
    const lines = plainToLines(text);
    if (lines.length === 0) return;
    lyrics.setPlain(lines);
    $<HTMLTextAreaElement>('tap-text').value = lines.join('\n');
  }
}

$('lrc-apply').addEventListener('click', () => showLyricsText($<HTMLTextAreaElement>('lrc-text').value));
$<HTMLInputElement>('lrc-file').addEventListener('change', async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  const text = await f.text();
  $<HTMLTextAreaElement>('lrc-text').value = text;
  showLyricsText(text);
});

let searchAbort: AbortController | null = null;
async function doSearch(): Promise<void> {
  const q = $<HTMLInputElement>('lrclib-q').value;
  const list = $('lrclib-results');
  searchAbort?.abort();
  searchAbort = new AbortController();
  list.replaceChildren(el('li', { className: 'muted small' }, 'Searching…'));
  try {
    const hits = rankHits(await searchLrclib(q, searchAbort.signal), state.song?.duration ?? null).slice(0, 12);
    if (hits.length === 0) {
      list.replaceChildren(el('li', { className: 'muted small' }, 'Nothing found. Try fewer words, or artist + title.'));
      return;
    }
    list.replaceChildren(...hits.map(hitItem));
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    list.replaceChildren(el('li', { className: 'bad small' }, err instanceof Error ? err.message : String(err)));
  }
}
function hitItem(h: LrclibHit): HTMLLIElement {
  const kind = h.syncedLyrics ? 'synced' : h.plainLyrics ? 'plain text' : h.instrumental ? 'instrumental' : 'no lyrics';
  const b = el(
    'button',
    { className: 'hit' },
    el('strong', {}, `${h.artistName} — ${h.trackName}`),
    el('span', { className: 'muted small' }, ` ${h.albumName ? `${h.albumName} · ` : ''}${formatClock(h.duration)} · ${kind}`),
  );
  b.disabled = !h.syncedLyrics && !h.plainLyrics;
  b.addEventListener('click', () => {
    const text = h.syncedLyrics ?? h.plainLyrics ?? '';
    $<HTMLTextAreaElement>('lrc-text').value = text;
    showLyricsText(text);
  });
  return el('li', {}, b);
}
$('lrclib-go').addEventListener('click', () => void doSearch());
$<HTMLInputElement>('lrclib-q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void doSearch();
});

$('nudge-minus').addEventListener('click', () => {
  $('nudge').textContent = `${lyrics.adjustNudge(-0.1).toFixed(1)} s`;
});
$('nudge-plus').addEventListener('click', () => {
  $('nudge').textContent = `${lyrics.adjustNudge(0.1).toFixed(1)} s`;
});
$('lyrics-full').addEventListener('click', () => {
  const wrap = $('lyrics-wrap');
  if (document.fullscreenElement) void document.exitFullscreen();
  else void wrap.requestFullscreen?.().catch(() => wrap.classList.toggle('pseudo-full'));
});

// Tap to sync
function tapStatus(): void {
  const t = state.tap;
  const s = $('tap-status');
  if (!t) {
    s.textContent = '';
    return;
  }
  s.textContent = t.done ? `All ${t.total} lines stamped. Save to keep the .lrc file.` : `Line ${t.stamped + 1} of ${t.total}: “${t.nextText}”`;
  $<HTMLButtonElement>('tap-tap').disabled = t.done;
  $<HTMLButtonElement>('tap-undo').disabled = t.stamped === 0;
  $<HTMLButtonElement>('tap-save').disabled = t.stamped === 0;
}
function tapNow(): void {
  const t = state.tap;
  if (!t || t.done) return;
  t.tap(player.currentTime);
  lyrics.setLrc({ lines: t.lines(), meta: {}, offsetMs: 0 });
  tapStatus();
}
$('tap-start').addEventListener('click', () => {
  const lines = plainToLines($<HTMLTextAreaElement>('tap-text').value);
  if (lines.length === 0) {
    $('tap-status').textContent = 'Paste the lyrics first, one line per row.';
    return;
  }
  if (!player.loaded) {
    $('tap-status').textContent = 'Make the karaoke track first, so there is something to play.';
    return;
  }
  state.tap = new TapSync(lines);
  lyrics.resetNudge();
  $('nudge').textContent = '0.0 s';
  void player.seek(0).then(() => (player.playing ? undefined : player.play()));
  tapStatus();
});
$('tap-tap').addEventListener('click', tapNow);
$('tap-undo').addEventListener('click', () => {
  state.tap?.undo();
  if (state.tap) lyrics.setLrc({ lines: state.tap.lines(), meta: {}, offsetMs: 0 });
  tapStatus();
});
$('tap-save').addEventListener('click', () => {
  const t = state.tap;
  if (!t) return;
  const text = toLrc(t.lines(), { ti: songBase(), length: formatClock(player.duration), re: 'browser-karaoke tap sync' });
  $<HTMLTextAreaElement>('lrc-text').value = text;
  download(text, `${songBase()}.lrc`, 'text/plain');
});

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  if (target.closest('input[type=text], input[type=search], input[type=number], textarea, select')) return;
  if (target.matches('input[type=range]') && e.code.startsWith('Arrow')) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (state.tap && !state.tap.done && player.playing) tapNow();
    else void togglePlay();
  } else if (e.code === 'Backspace' && state.tap) {
    e.preventDefault();
    $('tap-undo').click();
  } else if (e.code === 'ArrowLeft' && player.loaded) {
    void player.seek(player.currentTime - 5);
  } else if (e.code === 'ArrowRight' && player.loaded) {
    void player.seek(player.currentTime + 5);
  }
});

// ---------- debug / test hook ----------
(window as unknown as Record<string, unknown>).__karaoke = {
  state,
  engine,
  player,
  maxSeconds: MAX_SECONDS,
  encodeWav16,
  get result() {
    return state.result;
  },
};

renderModels();
renderBenchChecks();
renderBenchTable();
void initEnv();
