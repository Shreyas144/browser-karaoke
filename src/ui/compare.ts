/** "Compare models": run the same clip of the user's song through chosen models, then listen and pick. */
import type { ModelType } from 'unblend';
import { sliceBuffer, toAudioBuffer } from '../audio/decode';
import { TrackPlayer } from '../audio/player';
import { runBenchmark, toSaved } from '../bench/bench';
import { onMainsPower } from '../engine/env';
import { MODELS, modelInfo, resolvePrecision } from '../engine/models';
import { formatBytes, formatClock, formatDuration, speedText } from '../lib/format';
import type { Stereo } from '../lib/mix';
import { BENCH_KEY, benchKey, engine, gpuUnavailable, player, saveJson, settings, shaderF16, st, updateSettings } from '../state';
import { ensureAudio } from '../source';
import { $, el, toast } from './dom';

export interface CompareHooks {
  /** Models were downloaded or measured (refresh sizes and speed hints). */
  onModelsChanged(): void;
  /** The user picked a model from the table. */
  onUse(): void;
}

const preview = new TrackPlayer();
let hooks: CompareHooks;
let running = false;
let note = '';

function dialog(): HTMLDialogElement {
  return $<HTMLDialogElement>('compare');
}

function renderChecks(): void {
  const box = $('bench-models');
  const prev = new Set([...box.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter((c) => c.checked).map((c) => c.value));
  const first = box.childElementCount === 0;
  box.replaceChildren(
    ...MODELS.map((m) => {
      const precision = resolvePrecision(settings.precision, m, shaderF16());
      const blocked = m.webgpuRequired && gpuUnavailable();
      const cb = el('input', { type: 'checkbox', value: m.id, checked: !blocked && (first ? true : prev.has(m.id)), disabled: blocked });
      cb.addEventListener('change', updateTotal);
      const cached = st.cached.has(m.urls[precision]);
      return el(
        'label',
        { className: `check${blocked ? ' disabled' : ''}`, title: blocked ? 'Needs a GPU (WebGPU)' : '' },
        cb,
        ` ${m.label} `,
        el('span', { className: 'hint-s' }, cached ? '(downloaded)' : `(${formatBytes(m.bytes[precision])})`),
      );
    }),
  );
  updateTotal();
}

function chosen(): ModelType[] {
  return [...$('bench-models').querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter((c) => c.checked && !c.disabled).map((c) => c.value as ModelType);
}

function updateTotal(): void {
  const models = chosen();
  let dl = 0;
  for (const id of models) {
    const m = modelInfo(id);
    const p = resolvePrecision(settings.precision, m, shaderF16());
    if (!st.cached.has(m.urls[p])) dl += m.bytes[p];
  }
  $('bench-total').textContent =
    models.length === 0
      ? 'Pick at least one model.'
      : `${models.length} model${models.length > 1 ? 's' : ''} · ${dl > 0 ? `${formatBytes(dl)} to download first` : 'all downloaded already'}.`;
  $<HTMLButtonElement>('bench-run').disabled = running || models.length === 0;
}

let tablePending = false;
/** Download progress can fire hundreds of times a second; rebuild the table at most once per frame. */
function scheduleTable(): void {
  if (tablePending) return;
  tablePending = true;
  requestAnimationFrame(() => {
    tablePending = false;
    renderTable();
  });
}

function renderTable(): void {
  const tbody = $('bench-table').querySelector('tbody') as HTMLTableSectionElement;
  const rows = st.benchRows;
  if (rows.length === 0) {
    tbody.replaceChildren(el('tr', {}, el('td', { colSpan: 7, className: 'hint-s' }, 'No test run yet.')));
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
      const listen = el('td');
      const use = el('td');
      if (r.state === 'done' && r.instrumental && r.vocals) {
        const inst = r.instrumental;
        const voc = r.vocals;
        const b1 = el('button', { className: 'btn-sm', type: 'button', textContent: '▶ Karaoke' });
        const b2 = el('button', { className: 'btn-sm', type: 'button', textContent: '▶ Vocals' });
        b1.addEventListener('click', () => void playPreview(inst, voc, false));
        b2.addEventListener('click', () => void playPreview(inst, voc, true));
        listen.append(b1, b2);
        const u = el('button', { className: 'btn-sm', type: 'button', textContent: 'Use' });
        u.addEventListener('click', () => {
          preview.pause();
          updateSettings({ model: r.model, ...(settings.precision !== 'auto' ? { precision: r.precision } : {}) });
          hooks.onUse();
          dialog().close();
          toast(`${m.label} will be used for the next run.`);
        });
        use.append(u);
      }
      tr.append(
        el('td', {}, el('strong', {}, m.label), el('span', { className: 'hint-s' }, ` ${r.precision}`)),
        el('td', {}, r.backendUsed ? (r.backendUsed === 'webgpu' ? 'GPU' : 'CPU') : '—'),
        el('td', {}, r.downloadMs !== undefined ? `${formatDuration(r.downloadMs)}${r.downloadSource === 'cache' ? ' (cache)' : ''}` : '—'),
        el('td', {}, r.separateMs !== undefined ? formatDuration(r.separateMs) : '—'),
        el('td', { className: r.state === 'done' && r.rtf === best ? 'best' : '' }, status),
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
  preview.load({ inst: toAudioBuffer(inst), vocals: toAudioBuffer(voc) });
  preview.setGains(vocalsOnly ? { vocals: 1 } : { inst: 1 });
  await preview.play();
}

function setRunning(on: boolean): void {
  running = on;
  $('bench-stop').hidden = !on;
  $<HTMLButtonElement>('bench-run').hidden = on;
  $('cmp-bar-wrap').hidden = !on;
  for (const id of ['bench-len', 'bench-start']) $<HTMLInputElement | HTMLSelectElement>(id).disabled = on;
  for (const c of $('bench-models').querySelectorAll<HTMLInputElement>('input')) c.disabled = on || c.closest('.disabled') !== null;
  updateTotal();
}

function setBar(fraction: number, indeterminate: boolean): void {
  $('cmp-bar-wrap').classList.toggle('indeterminate', indeterminate);
  $('cmp-bar').style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 1000) / 10}%`;
}

async function run(): Promise<void> {
  const models = chosen();
  if (models.length === 0 || st.busy || !st.src) return;
  player.pause();
  preview.pause();
  const ac = new AbortController();
  st.busy = ac;
  setRunning(true);
  setBar(0, true);
  $('cmp-detail').textContent = 'Reading the audio…';
  note = '';
  $('bench-note').textContent = '';
  try {
    const audio = await ensureAudio(ac.signal, (text, frac) => {
      $('cmp-detail').textContent = text;
      setBar(frac ?? 0, frac === null);
    });
    await engine.unload(); // free GPU memory held by the main engine
    const len = Number($<HTMLSelectElement>('bench-len').value);
    let start = Number($<HTMLInputElement>('bench-start').value) || 0;
    if (start + len > audio.duration) start = Math.max(0, audio.duration - len);
    const clip = sliceBuffer(audio, start, len);
    const onMains = await onMainsPower();
    const t0 = performance.now();
    st.benchRows = await runBenchmark({
      clip,
      models,
      precision: settings.precision,
      backend: settings.backend,
      shifts: settings.shifts,
      instrumentalMode: settings.method,
      shaderF16: shaderF16(),
      onMains,
      signal: ac.signal,
      onUpdate: (rows, i) => {
        st.benchRows = rows;
        const r = rows[i];
        const done = rows.filter((x) => x.state === 'done' || x.state === 'failed' || x.state === 'cancelled').length;
        const sub = r.live ? r.live.fraction : 1;
        setBar((done + (r.state === 'done' || r.state === 'failed' ? 0 : sub)) / rows.length, r.live?.phase === 'Compiling');
        $('cmp-detail').textContent =
          `Testing ${modelInfo(r.model).label} (${i + 1} of ${rows.length}): ${r.live?.phase ?? r.state}` +
          `${r.live && r.live.phase !== 'Compiling' ? ` ${Math.round(r.live.fraction * 100)}%` : ''} · elapsed ${formatDuration(performance.now() - t0)}`;
        scheduleTable();
      },
    });
    for (const r of st.benchRows) {
      if (r.state === 'done' || r.state === 'failed') st.bench[benchKey(r.model, r.precision)] = toSaved(r);
    }
    saveJson(BENCH_KEY, st.bench);
    note =
      `Clip: ${formatClock(start)}–${formatClock(start + clip.duration)} of ${st.src.name}. ` +
      `Power: ${onMains === null ? 'unknown' : onMains ? 'plugged in' : 'on battery (laptops can be several times slower on battery)'}. ` +
      'Short clips run a little slower per second than whole songs, so full-song times are usually a bit better than this.';
    $('cmp-detail').textContent = ac.signal.aborted ? 'Stopped.' : 'Done. Press Listen to hear each result.';
  } catch (err) {
    if (!ac.signal.aborted) {
      console.error(err);
      $('cmp-detail').textContent = err instanceof Error ? err.message : String(err);
    } else {
      $('cmp-detail').textContent = 'Stopped.';
    }
  } finally {
    st.busy = null;
    setRunning(false);
    $('bench-note').textContent = note;
    renderTable();
    hooks.onModelsChanged();
  }
}

export function openCompare(): void {
  if (!st.src) {
    toast('Add a song first. The comparison runs on a short clip of it.');
    return;
  }
  if (st.busy) {
    toast('Wait for the current job to finish first.');
    return;
  }
  $('cmp-song').textContent = st.src.name;
  const len = st.audio && st.audioFor === st.src ? st.audio.duration : st.src.duration;
  if (len > 0) {
    const start = $<HTMLInputElement>('bench-start');
    start.max = String(Math.max(0, Math.floor(len - 5)));
    if (Number(start.value) > len - 10) start.value = String(Math.max(0, Math.floor(len / 3)));
  }
  renderChecks();
  renderTable();
  $('bench-note').textContent = note;
  $('cmp-detail').textContent = '';
  if (!dialog().open) dialog().showModal();
}

export function refreshCompare(): void {
  if (dialog().open && !running) renderChecks();
}

export function initCompare(h: CompareHooks): void {
  hooks = h;
  $('bench-run').addEventListener('click', () => void run());
  $('bench-stop').addEventListener('click', () => st.busy?.abort());
  $('cmp-close').addEventListener('click', () => dialog().close());
  dialog().addEventListener('close', () => {
    preview.pause();
    if (running) st.busy?.abort();
  });
  // A click on the backdrop (the dialog element itself) closes it.
  dialog().addEventListener('click', (e) => {
    if (e.target === dialog()) dialog().close();
  });
  renderChecks();
  renderTable();
}
