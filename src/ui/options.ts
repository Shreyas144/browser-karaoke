/** The Options popover: Simple and Professional settings. */
import { clearModelCache } from 'unblend';
import { MODELS, REFERENCE_MINUTES, modelInfo, resolvePrecision, type ModelInfo } from '../engine/models';
import { approxMinutes, formatBytes } from '../lib/format';
import {
  SIMPLE_MODELS,
  isCustom,
  resetSettings,
  type BackendSetting,
  type MethodSetting,
  type PrecisionSetting,
  type Settings,
} from '../lib/settings';
import { clearSttCache } from '../stt/client';
import { benchKey, engine, gpuUnavailable, settings, shaderF16, st, updateSettings } from '../state';
import { $, escapeHtml, toast } from './dom';

export interface OptionsHooks {
  /** A setting that changes what the Done page shows (level, vocal level…). */
  onChange(): void;
  onLyricsToggle(): void;
  onCompare(): void;
  /** Called after the model cache is cleared. */
  onModelsCleared(): void;
}

const SIMPLE_LABEL: Record<string, string> = { scnet_small: 'Small', htdemucs: 'Balanced', scnet_xl_wide_v5: 'Best quality' };

/** Minutes for a 4-minute song: measured on this device when known, else the reference laptop. */
function minutesFor(m: ModelInfo): number {
  const precision = resolvePrecision(settings.precision, m, shaderF16());
  const measured = st.bench[benchKey(m.id, precision)];
  return measured?.state === 'done' && measured.rtf ? 4 / measured.rtf : REFERENCE_MINUTES[m.id];
}

function sizeOf(m: ModelInfo): string {
  return formatBytes(m.bytes[resolvePrecision(settings.precision, m, shaderF16())]);
}

function describe(m: ModelInfo): string {
  return `${m.blurb} ${sizeOf(m)} · ${approxMinutes(minutesFor(m))} for a 4-minute song.`;
}

let hooks: OptionsHooks;

function renderSimpleModels(): void {
  const box = $('simple-models');
  box.replaceChildren();
  for (const id of SIMPLE_MODELS) {
    const m = modelInfo(id as never);
    const blocked = m.webgpuRequired && gpuUnavailable();
    const label = document.createElement('label');
    label.className = 'model';
    if (blocked) label.title = 'Needs a GPU (WebGPU), which is not available here.';
    label.innerHTML =
      `<input type="radio" name="smodel" value="${m.id}"${m.id === settings.model ? ' checked' : ''}${blocked ? ' disabled' : ''}>` +
      `<span><b>${SIMPLE_LABEL[id] ?? escapeHtml(m.label)}${id === 'scnet_small' ? ' <span class="tag">Recommended</span>' : ''}</b>` +
      `<small>${sizeOf(m)} · ${approxMinutes(minutesFor(m))} for a 4-minute song${blocked ? ' · needs a GPU' : ''}</small></span>`;
    box.append(label);
  }
}

function renderProModels(): void {
  const sel = $<HTMLSelectElement>('p-model');
  sel.replaceChildren(
    ...MODELS.map((m) => {
      const o = new Option(`${m.label} · ${sizeOf(m)} · ${approxMinutes(minutesFor(m))}`, m.id);
      o.disabled = m.webgpuRequired && gpuUnavailable();
      return o;
    }),
  );
}

/** Push the settings into every control and show or hide what the level allows. */
export function syncOptions(): void {
  const s = settings;
  const pro = s.level === 'pro';
  document.querySelector<HTMLInputElement>(`input[name=level][value=${s.level}]`)!.checked = true;
  $('simple-set').hidden = pro;
  $('pro-set').hidden = !pro;
  $('pro-tools').hidden = !pro;
  $('stems-row').hidden = !pro;
  $('opt-lv').hidden = !pro;
  renderSimpleModels();
  renderProModels();
  document.querySelectorAll<HTMLInputElement>('input[name=squality]').forEach((r) => (r.checked = Number(r.value) === s.shifts));
  document.querySelectorAll<HTMLInputElement>('input[name=pshifts]').forEach((r) => (r.checked = Number(r.value) === s.shifts));
  $<HTMLSelectElement>('p-model').value = s.model;
  $('p-mdesc').textContent = describe(modelInfo(s.model as never));
  $<HTMLSelectElement>('p-backend').value = s.backend;
  $<HTMLSelectElement>('p-precision').value = s.precision;
  $<HTMLSelectElement>('p-method').value = s.method;
  $<HTMLInputElement>('p-vlevel').value = String(s.vlevel);
  $('p-vlevel-o').textContent = `${s.vlevel}%`;
  $<HTMLInputElement>('opt-vocals').checked = s.vocals;
  $<HTMLInputElement>('p-stems').checked = s.stems;
  $<HTMLInputElement>('opt-lyrics').checked = s.lyrics !== 'off';
  $<HTMLInputElement>('opt-keep').checked = s.keepSongs;
  // The Options row and the Done-page switch are the same setting.
  const lyOn = document.getElementById('ly-on') as HTMLInputElement | null;
  if (lyOn) lyOn.checked = s.lyrics !== 'off';
  $('custom-note').hidden = !(!pro && isCustom(s));
  $('engine-note').textContent = engineNote();
}

function engineNote(): string {
  const env = st.env;
  if (!env) return 'Checking the GPU…';
  const bits = [env.webgpu ? `GPU ready${env.adapter ? ` (${env.adapter})` : ''}` : 'No GPU found: CPU only, much slower'];
  if (env.webgpu) bits.push(env.shaderF16 ? 'fp16 shaders' : 'no fp16 shaders');
  bits.push(env.isolated ? `CPU threads: ${env.cores}` : 'CPU: single thread');
  return bits.join(' · ');
}

export function closeOptions(): void {
  $('opts').hidden = true;
  $('opt-btn').setAttribute('aria-expanded', 'false');
}

export function initOptions(h: OptionsHooks): void {
  hooks = h;
  const apply = (patch: Partial<Settings>, lyrics = false) => {
    updateSettings(patch);
    syncOptions();
    hooks.onChange();
    if (lyrics) hooks.onLyricsToggle();
  };

  $('opts').addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    const n = t.name || t.id;
    switch (n) {
      case 'level':
        return apply({ level: t.value as Settings['level'] });
      case 'smodel':
      case 'p-model':
        return apply({ model: t.value });
      case 'squality':
      case 'pshifts':
        return apply({ shifts: Number(t.value) });
      case 'p-backend':
        return apply({ backend: t.value as BackendSetting });
      case 'p-precision':
        return apply({ precision: t.value as PrecisionSetting });
      case 'p-method':
        return apply({ method: t.value as MethodSetting });
      case 'opt-vocals':
        return apply({ vocals: (t as HTMLInputElement).checked });
      case 'p-stems':
        return apply({ stems: (t as HTMLInputElement).checked });
      case 'opt-lyrics':
        return apply({ lyrics: (t as HTMLInputElement).checked ? 'online' : 'off' }, true);
      case 'opt-keep':
        return apply({ keepSongs: (t as HTMLInputElement).checked });
    }
  });
  $('p-vlevel').addEventListener('input', (e) => {
    updateSettings({ vlevel: Number((e.target as HTMLInputElement).value) });
    $('p-vlevel-o').textContent = `${settings.vlevel}%`;
    hooks.onChange();
  });
  $('reset').addEventListener('click', () => apply(resetSettings(settings)));
  document.addEventListener('bk:settings', () => syncOptions());

  $('tool-compare').addEventListener('click', () => {
    closeOptions();
    hooks.onCompare();
  });
  $('tool-clear').addEventListener('click', async () => {
    if (st.busy) {
      toast('Wait for the current job to finish first.');
      return;
    }
    if (!confirm('Delete all downloaded models (vocal removal and lyrics writing) from this browser? They download again when needed.')) return;
    await engine.unload();
    await clearModelCache();
    await clearSttCache();
    hooks.onModelsCleared();
    toast('Downloaded models deleted.');
  });

  $('opt-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = $('opts').hidden;
    $('opts').hidden = !open;
    $('opt-btn').setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!$('opts').hidden && !$('opts').contains(e.target as Node)) closeOptions();
  });
  // The "Done" button only shows on phones, where the panel fills the screen.
  $('opt-done').addEventListener('click', () => {
    closeOptions();
    $('opt-btn').focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('opts').hidden) {
      closeOptions();
      $('opt-btn').focus();
    }
  });
  syncOptions();
}
