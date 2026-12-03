# Browser Karaoke Maker — Research & Plan

Status: plan v0.2, 2026-12-02. **Phases 0–3 built and tested locally** (see §10). Not yet pushed to GitHub (needs Shreyas's GitHub login; steps in README). Author: Claude + Shreyas.

## 1. Goal

A static web app, hosted on GitHub Pages, that takes a song file (mp3/m4a/flac/wav) and removes the lead vocal **entirely in the browser**, so the user can sing over the result. Neural-network weights are fetched from Hugging Face. Personal use: one user, one machine (desktop Windows, Edge/Chrome), songs the user already owns.

Non-goals for v1: accounts, a backend, mobile polish (done later, §10c), streaming from YouTube/Spotify, sharing songs, mic recording or pitch scoring.

## 1a. Decisions made (Shreyas, 2026-12-02)

| # | Decision | Effect on plan |
|---|---|---|
| 1 | **Engine: `unblend`, spike first.** | Phase 0 and MVP use the `unblend` npm package; vendor/fork only if it breaks. |
| 2 | **Features beyond MVP: synced lyrics only.** | Key shift/tempo, a permanent song library, MP3 export and PWA are **not** in scope; moved to the backlog (§7). (Two exceptions he asked for on 2026-12-03: writing lyrics out with Whisper, §10a, and a one-day library of finished songs, §10b.) |
| 3 | **If the GPU is slow: let the user test every model, with a progress bar.** | No silent fallback. The app ships a model picker and a "Test all models" benchmark mode, with a live progress bar and elapsed/ETA, so Shreyas picks by measured speed vs. quality. Model picker + progress bar move into the MVP. |
| 4 | **Public GitHub repo, free Pages.** | Repo name still to choose (default `browser-karaoke`); it becomes the URL path and the Vite `base`. |

## 2. How it works (end to end)

```
file ──► decodeAudioData (44.1 kHz stereo Float32)
      ──► Web Worker
            ├─ slice into overlapping segments (htdemucs: 343,980 samples ≈ 7.8 s, 50 % overlap)
            ├─ per segment: STFT (JS) → ONNX model (onnxruntime-web, WebGPU, WASM fallback) → iSTFT (JS)
            └─ triangular-weighted overlap-add → stems (vocals, drums, bass, other)
      ──► instrumental = drums + bass + other      (or the model's own "other"/instrumental stem)
      ──► cache stems in IndexedDB/OPFS
      ──► Web Audio player: instrumental + vocals × slider, key shift, tempo, A/B loop, optional lyrics
      ──► export WAV (later MP3)
```

Why the pieces look like this:

- **Models are ONNX graphs without STFT/iSTFT.** `torch.onnx.export` cannot trace the complex-tensor ops, so every browser export (WebNN demo, unblend, demucs-web) cuts the graph before the STFT and after the iSTFT and re-implements those two stages in JavaScript. We must do the same, or use a library that already does.
- **Segmenting is mandatory.** Models take a fixed-length window. Overlap-add hides the seams.
- **ONNX Runtime Web** is the only mature runtime for this: WebGPU execution provider for speed, WASM for fallback. onnxruntime-web `1.26.0` is what the unblend package pins; the JS glue and `.wasm` must be the same version.
- **Karaoke = everything except the vocals.** With a 4-stem model, sum the three non-vocal stems. Keeping the vocal stem lets us offer a *vocal level slider* (0 % = full karaoke, 15 % = guide vocal), which is the nicest karaoke feature and costs nothing extra.

## 3. Models (verified against the Hugging Face API on 2026-12-02)

All sizes are the real file sizes from the HF API. "Licence" is what the repo card/README says; for personal, non-redistributed use it is moot, but it matters if we mirror files to our own public HF repo.

| # | Model | Stems | Size (download) | Licence | Browser-ready ONNX on HF | Notes |
|---|---|---|---|---|---|---|
| A | **HTDemucs v4** (Meta) | drums, bass, other, vocals | 85 MB fp16 / 169 MB fp32 ([Ryan5453/unblend](https://huggingface.co/Ryan5453/unblend)); 169 MB ([webnn/stem-separator](https://huggingface.co/webnn/stem-separator)); 174 MB ([Ghilda/htdemucs-onnx](https://huggingface.co/Ghilda/htdemucs-onnx)) | MIT (Meta repo); unblend table says "unlicensed" for its copy | Yes, several | The safe default. Several independent browser projects run it. unblend's fp16 file stores fp16 weights but computes in fp32, and is bit-identical to fp32 (Meta's checkpoint is already fp16). |
| A′ | HTDemucs, mixed-precision, 21 chained pieces ([monteslu/htdemucs-web-onnx](https://huggingface.co/monteslu/htdemucs-web-onnx)) | 4 | 126 MB total | MIT | Yes | Built so the GPU can still render UI during separation (each piece 10–30 ms). Needs onnxruntime-web WebGPU and a CPU-pinned normalisation prologue. Consider only if the UI freezes during separation. |
| B | **Mel-Band RoFormer (Kim vocals)** | vocals, other | 473 MB fp16 / 946 MB fp32 (unblend); 464 MB fp16 ([audiojs/mel-roformer](https://huggingface.co/audiojs/mel-roformer)) | MIT (per unblend table) | Yes | Highest-quality vocal/instrumental split of what is available in-browser, but 5× the download and much heavier compute. fp16 compute needs the WebGPU `shader-f16` feature; unblend falls back to WASM for this model when missing. |
| C | **MDX-Net family** (UVR): `UVR-MDX-NET-Inst_HQ_3`, `Kim_Vocal_2`, `UVR_MDXNET_KARA_2` | 2 | 67 / 67 / 53 MB | MIT (per repo card) | ONNX files exist ([Acapellas/uvr5-models](https://huggingface.co/Acapellas/uvr5-models), [Politrees/UVR_resources](https://huggingface.co/Politrees/UVR_resources)), but **no browser pipeline exists** | Small and fast. `Inst_HQ_3` outputs the instrumental directly (best fit for karaoke, no subtraction). `KARA_2` is trained to remove lead vocal and keep backing vocals. Cost: we must write the STFT params ourselves (n_fft/hop/dim_f live in UVR's model-data table, not in the ONNX). |
| D | SCNet small / XL ([unblend](https://huggingface.co/Ryan5453/unblend)) | 4 | 27 MB / 115 MB fp16 | "unlicensed" | Yes | Small, fast alternative to HTDemucs. Not evaluated for quality here. |
| E | **Mel-Roformer Karaoke** (aufr33 & viperx) | lead vs backing vocals | ~913 MB `.ckpt` | per repo | **No ONNX found** ([jarredou repo](https://huggingface.co/jarredou/aufr33-viperx-karaoke-melroformer-model)) | The only genuinely karaoke-specific modern model (separates *lead* from *backing* vocals, filename quotes SDR 10.1956). Would need our own ONNX export. Stretch goal only. |

Skipped on purpose (background knowledge, not re-verified this session): Spleeter (TensorFlow, older, lower quality than the above) and Open-Unmix (same). No reason to pick them over A–C.

**Recommendation:** ship **A (HTDemucs, unblend fp16, 85 MB)** as the default, with **B (Mel-Band RoFormer)** as an opt-in "High quality" option if the spike shows the Iris Xe can run it. Treat **C** as a later "Fast" option. Keep **E** as a research item.

### Where the model files live

Use Hugging Face as requested. Two options:

1. **Point straight at `Ryan5453/unblend`** — zero work, URLs are already pinned to immutable HF revisions, but it is someone else's repo and may move.
2. **Mirror the 1–3 files we use into our own HF model repo** (`<user>/browser-karaoke-models`) and pin a commit hash in the app. Recommended once the model choice is final. Do this with `huggingface_hub` upload; add the original licence/provenance to the model card.

**CORS verified.** From an `Origin: https://shreyas.github.io` test: `huggingface.co/<repo>/resolve/main/<file>` answers `302` with `Access-Control-Allow-Origin`, and the CDN target (`us.aws.cdn.hf.co/...`) answers `200` with `access-control-allow-origin: *`, `accept-ranges: bytes`, and a preflight `OPTIONS` with `Range` allowed. So a plain `fetch()` from a GitHub Pages origin works, including streaming with progress and Range requests. (Unauthenticated; HF exposes `RateLimit` headers, so cache the model after first download — see §6.)

## 4. Hosting constraints (GitHub Pages)

- **Static only, files ≤ 100 MB, site ≈ 1 GB soft limit.** Models cannot live in the repo anyway (85–470 MB) — HF solves that. The app bundle and ORT `.wasm` files (~10–25 MB) fit.
- **No custom headers → no cross-origin isolation → no `SharedArrayBuffer` → WASM threads off.** WebGPU does not need isolation, so the fast path is unaffected. For multi-threaded WASM fallback, add the `coi-serviceworker` shim (re-registers a service worker that injects COOP/COEP; costs one reload on first visit). Alternative: load ORT `.wasm` from jsDelivr at the exact pinned version (`wasmPaths`).
- **Repo must be public** on a free GitHub plan (Pages on private repos needs a paid plan — verify before relying on it). The site is public but contains no songs and no model weights; all audio stays in the user's browser.
- **Git root warning:** `browserKaroke/` is currently inside the home-directory git repo (`C:/Users/shrey`). Create the GitHub repo by running `git init` **inside** `browserKaroke/` so it becomes its own repo (nested repo), or the Pages repo will be the whole home folder.
- Deploy: GitHub Actions → `actions/upload-pages-artifact` + `actions/deploy-pages`. Vite `base` must be `/<repo-name>/`.

## 5. Will it run on this machine?

Measured/known: **Intel Iris Xe (i7-11370H, 4 cores), 15.8 GB RAM, Windows 11.** The GPU shares system RAM (`AdapterRAM` reports a misleading 2 GB).

Known from other people's numbers (discrete AMD RX 7600): monteslu measured ~22× real-time for the 21-piece HTDemucs with WebGPU. An Iris Xe is far weaker, and WebGPU on integrated GPUs is the main unknown. **I have not measured speed on this machine; the spike (Phase 0) exists to do exactly that.** From earlier work on this machine: plug in AC (battery runs 4–6× slower), and headless Edge exposes the real Iris Xe, so Playwright-on-Edge can benchmark it.

Expectations to test, not promises:
- HTDemucs on WebGPU: plausible, minutes per song. WASM-only fallback: much slower; usable only for short clips.
- Mel-Band RoFormer (473 MB, fp16 compute): the risky one. May lack `shader-f16` on this driver; may exhaust shared GPU memory; may fall back to WASM and be impractically slow.
- Use Edge or Chrome desktop as the primary target. Firefox/Safari get WASM only unless their WebGPU is on.

**Measured 2026-12-02 (on AC power, see `docs/SPIKE_RESULTS.md`):** WebGPU works on the Iris Xe and `shader-f16` is present, so every model ran on the GPU in fp16. Separation time for a 4-minute song ≈ HTDemucs 6-stem 2.3 min, HTDemucs 3.3 min, SCNet Small 5.2 min, Mel-Band RoFormer 11 min, BS-RoFormer 16 min, SCNet XL 54 min. Gate passed: HTDemucs is well under the 10-minute target. Both RoFormers run (the risk in the bullet above did not happen), just slowly.

## 6. Architecture

**Stack:** Vite + TypeScript, no UI framework at first (one page, one worker); add Preact only if the UI grows. Vitest for DSP unit tests; Playwright (Edge channel) for end-to-end.

```
src/
  main.ts                 UI wiring
  audio/decode.ts         decodeAudioData wrapper, resample to 44.1 kHz, mono→stereo
  audio/player.ts         Web Audio graph: inst + vocals gain, seek, loop, key shift/tempo
  audio/wav.ts            16/24-bit WAV encoder (MP3 later)
  separation/worker.ts    owns ORT session; messages: load, separate, cancel, progress
  separation/models.ts    registry: id → URL (pinned HF rev), size, sha256, stft params, stems
  separation/stft.ts      STFT/iSTFT (only if we do not use unblend)
  separation/chunking.ts  segment + overlap-add
  store/cache.ts          Cache Storage (model bytes), OPFS/IndexedDB (stems per song hash)
  lyrics/ (phase 2)       LRC parser + highlight
public/                   ort wasm (pinned), coi-serviceworker.js
```

**Key design decisions**

- **D1 — Build on `unblend` or write our own pipeline?** [`unblend`](https://github.com/Ryan5453/unblend) (MIT, npm, updated 2026-12-01, 37 stars) already does decode-agnostic separation for HTDemucs, Mel-Band RoFormer, SCNet with STFT/iSTFT, chunking, Cache Storage, progress, abort, `shifts` option, WebGPU→WASM fallback. Risk: young, single-maintainer. Alternative reference: [`timcsy/demucs-web`](https://github.com/timcsy/demucs-web) (MIT) for HTDemucs only. **Plan:** use unblend for the spike and MVP; vendor or fork it later if it breaks. Write our own only for MDX-Net (model C).
- **D2 — Separation runs in a Worker**, never on the main thread; one session at a time; `separate()` rejection after abort means we recreate the separator.
- **D3 — Memory budget.** 4-min stereo at 44.1 kHz = ~85 MB Float32 per track. Keep only instrumental + vocals (≈170 MB), drop drums/bass/other after summing. Cap input at ~10 min in v1.
- **D4 — Caching.** Model bytes → Cache Storage (unblend does it; entries keyed by immutable URL). Stems → OPFS keyed by SHA-256 of the input file, stored as 16-bit WAV or FLAC, so a song is separated once. "Clear cache" button.
- **D5 — Precision.** HTDemucs fp16 file is free (bit-identical). For RoFormers, request fp16 only when `adapter.features.has('shader-f16')`, else fp32 (2× download) or WASM.
- **D6 — Output quality knobs.** `shifts` (random sub-second shifts averaged; cost is linear) as a "Better quality (slower)" option.

## 7. Phased plan

**Phase 0 — Spike & decision gate (≈1 day).** Minimal Vite page using `unblend`: load `htdemucs` fp16 from HF, separate a 30 s clip, log WebGPU vs WASM time on AC power and battery; repeat for `melband_roformer_kim`; check `shader-f16` and GPU memory behaviour. Listen to results on 3 of the user's songs. **Gate:** is HTDemucs fast enough (target: a 4-min song in ≲10 min on WebGPU)? Does RoFormer run at all? Output: filled-in results table in `docs/SPIKE_RESULTS.md` and a final model choice.

**Phase 1 — MVP (≈3 days).** File picker/drag-drop → decode → **model picker** (every `unblend` browser model: HTDemucs, SCNet small/XL, Mel-Band RoFormer, BS-RoFormer; each shows download size, and "downloaded / not downloaded") → separate with a **live progress bar** (download → compile → per-segment, elapsed time, ETA, real-time-factor) and cancel → play instrumental with vocal slider and seek → download WAV. **"Test all models" mode:** runs a fixed 30 s clip (or the user's own song's first 30 s) through each model in turn on the selected backend, and prints a table (download time, load/compile time, separation time, ×real-time, backend used, failures such as missing `shader-f16`) so the user can compare speed and listen to each result. Model bytes cached in Cache Storage. Deploy to GitHub Pages via Actions. Done = user can karaoke-ify a real song on the deployed site and has measured every model on his own GPU.

**Phase 2 — Synced lyrics (≈2 days).** Paste or load an `.lrc` file; parser + highlighted scrolling lines synced to the player clock; manual offset nudge (±0.1 s) for badly timed files. Optional: auto-fetch from LRCLIB (its CORS and terms are **not checked**; verify before building).

**Phase 3 — Quality & polish (≈1–2 days).** `shifts` toggle ("better quality, slower"), mirror the chosen model files into our own HF repo with pinned commit hash and provenance card, error-handling pass (no WebGPU, OOM, offline, bad file).

**Backlog (not selected by Shreyas on 2026-12-02; revisit only if wanted):** key shift ± semitones and tempo (time-stretch in an AudioWorklet), A/B loop and waveform, song library in OPFS (separate each song once), MP3 export (lamejs/WebCodecs), PWA offline install, MDX-Net `Inst_HQ_3` (needs our own STFT pipeline), aufr33/viperx karaoke Mel-Roformer ONNX export (lead vs backing vocals), `monteslu` chained-piece HTDemucs if the UI freezes during separation.

## 8. Testing & verification

- **Unit (Vitest):** STFT→iSTFT round trip error < 1e-5; overlap-add of constant signal returns constant; WAV encoder header/length; LRC parser.
- **Reference parity:** run the same 10 s clip through the Python `unblend` package (or Meta `demucs`) and compare stems with the browser output — expect correlation ≥ 0.99 per stem (fp16 RoFormer may be slightly lower).
- **Objective sanity check:** build a synthetic mix from a known instrumental plus a known isolated vocal (both from a freely licensed source), separate, and compute SNR of recovered instrumental vs. original. Track across model options.
- **Subjective:** fixed A/B listening list of 5 songs (pop, rock, rap, ballad, one with heavy backing vocals); record notes per model in `docs/SPIKE_RESULTS.md`.
- **E2E (Playwright, Edge):** load deployed preview, upload 10 s clip, wait for completion, assert both stems exist and are non-silent, cancel mid-run works, second run hits cache (no network for model).
- **Failure modes to test:** no WebGPU; `shader-f16` missing; GPU OOM; offline after first load; corrupt/unsupported audio file; model download interrupted (must not be cached partial — unblend only stores complete downloads).

## 9. Risks & open questions

| Risk | Impact | Mitigation |
|---|---|---|
| Iris Xe too slow for WebGPU HTDemucs | App unusable | Phase 0 measures first. Per decision 3 there is no silent fallback: the user runs "Test all models" and chooses by measured speed (SCNet small is the lightest `unblend` model at 27 MB) |
| Mel-Band RoFormer unrunnable on iGPU | No "high quality" tier | Treat as optional; skip if spike fails |
| `unblend` is young and may change/break | Rework | Pin npm version and HF revisions; vendor if needed |
| Vocal stem leaks into instrumental (reverb tails, backing vocals) | Karaoke sounds "watery" | Expected with any model; offer vocal slider, `shifts`, model choice; E (lead/backing) in Phase 4 |
| HF changes CORS or rate-limits | Model won't load | CORS verified today; cache model locally; fallback to loading from a local file picker |
| Nested git repo / wrong Pages repo | Deploys the wrong thing | `git init` inside `browserKaroke/` before first commit |
| Copyright | Public Pages site hosting audio | No audio is ever uploaded or hosted; only the user's own files, processed locally |

**Still open for Shreyas** (decisions 1–4 are in §1a):
1. GitHub repo name. Default **`browser-karaoke`**.
2. Max song length for v1. Default **10 min** (memory budget, §6 D3).
3. Go-ahead to start Phase 0.

## 10. Build status (2026-12-02)

| Phase | Status | Evidence |
|---|---|---|
| 0 Spike | Done | `npm run bench` ran every model on this laptop; results in `docs/SPIKE_RESULTS.md` and `docs/bench/*.json` |
| 1 MVP | Done | Song decode (10-min cap), model picker with sizes/"downloaded"/measured-speed badges, progress bar (download → compile → per-segment, elapsed, time left, speed), cancel, two-track player with vocal/music/volume sliders, WAV downloads, Test-all-models mode with Listen/Use, model cache. E2E-tested in headless Edge on the real GPU. |
| 2 Synced lyrics | Done | Load/paste `.lrc` or plain text, LRCLIB search (CORS verified, mocked in E2E), tap-to-sync → `.lrc` download, click-to-seek, ±0.1 s nudge, full screen |
| 3 Polish | Partly | `shifts` quality option, friendly error messages (OOM, fp16, network), storage estimate + "Delete downloaded models", persistent-storage request. **Not done:** own HF mirror (needs Shreyas's HF account; the app uses unblend's immutable-revision URLs, which is stable as long as that repo exists). |
| Deploy | Ready, not run | `.github/workflows/deploy.yml`; subpath `/browser-karaoke/` tested with a static server (isolation + no 404s). Push needs Shreyas's GitHub credentials. |

Deviations from the plan text above: none in behaviour. Implementation notes: Vite 8 + TypeScript 7, `unblend` pinned to 1.0.1 (onnxruntime-web 1.26.0), `coi-serviceworker` 0.1.7, Playwright 1.65 for E2E.

## 10a. UI v2 (2026-12-03)

`mockup/simple-ui.html` (Shreyas's approved prototype) became the real UI. Same engine and decisions as above; what changed:

- **One flow:** one field (drop a file, drop a video, or paste a YouTube link) → progress → player + downloads. Restart and Redo on the last page.
- **Simple / Professional options.** Simple: default model (SCNet Small, 27 MB), a quality choice, vocal guide and lyrics switches. Professional: any of the six models, shifts, karaoke construction, vocal guide level, per-instrument stems, run-on backend, tools (Compare models, delete downloads).
- **Track player:** original, karaoke, vocals, vocals + music mix; with per-instrument solos when the model splits instruments. All tracks start together; switching is a gain change.
- **Lyrics follow whichever track plays.** Automatic LRCLIB lookup by title/file name and length; manual search, paste, tap-sync, nudge, full screen.
- **YouTube** needs the optional local helper (`npm run yt-helper`, yt-dlp + ffmpeg on 127.0.0.1:8787). A static page cannot fetch YouTube audio.
- **Compare models** is a dialog (formerly a page section); the bench specs drive it.
- **Writing the lyrics out from the audio (speech-to-text)** was first left out on purpose (second onnxruntime copy, weak on singing and on Malayalam) and then built on 2026-12-03 because Shreyas asked for it: Whisper through Transformers.js, `src/stt/`. It stays weak on Malayalam; the UI and README say so.

## 10b. One-day library (2026-12-03)

Shreyas asked what happens to the split songs. Before this they lived only in memory (gone on Start over, a new song, or a reload). He chose a **library kept for one day** over deleting on leave.

- **What is kept:** each finished song, saved in the background right after the Done page shows: the decoded original, the karaoke base (`inst`), the vocals and any instrument stems as 16-bit 44.1 kHz WAV (about 10 MB per minute per track), the run details (model, passes, vocal level…) and the lyrics (also when found or edited later).
- **Where:** IndexedDB `bk-library`, stores `songs` (records) and `blobs` (one WAV per track, key `<id>/<track>`). The record is written last; loose files from a save that was cut short are swept when the page opens. The browser is asked to treat storage as persistent (`requestPersistence`, already done at start).
- **Expiry:** 24 h after it was made. Checked when the page opens, every minute while it is open, and when the tab becomes visible again; also by hand (× on a row, Delete all, Remove now on the Done page). Nothing runs while the site is closed, so an expired song is removed the next time the site opens.
- **Limits:** 8 songs and 2 GB; saving another song removes the oldest first, and also when the browser reports too little free space. If it still cannot fit, the Done page says "Not saved" and the files can be downloaded as usual.
- **Redo** of a saved song replaces its saved copy (same source object). **Open** restores tracks, run details and lyrics with no new separation and no new lyrics lookup, and Redo works on it (the saved original is re-separated).
- **Off switch:** Options → Saved songs → "Keep finished songs for 1 day" (default on). Switching it off does not delete what is already saved.
- **Code:** `src/lib/library.ts` (pure rules, unit-tested), `src/library/store.ts` (IndexedDB), `src/library/songs.ts` (save and load), `src/ui/library.ts` (list, note, timers). Test hook `__karaoke.library`.

## 10c. Phones (2026-12-03)

"Mobile polish" was a v1 non-goal; Shreyas asked for a mobile-responsive layout on 2026-12-03.

- **Found by driving the real app in phone emulation** (390, 360, 320 px wide, touch): the page already fitted at 360 and up, but at 320 the header ran past the edge with the Pro badge on, the page column ran 14 px past its side padding (the field's intrinsic width held the grid column open), and almost every control was smaller than a finger (33 to 42 px high). The Compare models list also showed green circles instead of check boxes (a CSS class shared with the Done page's tick; desktop too).
- **Changes:** `viewport-fit=cover` and safe-area padding; `theme-color`; `grid-template-columns: minmax(0, 1fr)` on `main`; at 400 px or less the Options button keeps only its icon; at 560 px or less Options is a fixed sheet (it used to be absolutely positioned and could be scrolled out of sight on the long Done page) with a sticky Done button; `pointer: coarse` sets 44 px targets and 16 px text in fields; hover-only effects are limited to `hover: hover`; the field hint is shorter on narrow screens and says "Pick" instead of "Drop" on touch screens; recent-songs header and the custom-mix slider wrap instead of squeezing.
- **Tested:** `tests/e2e/mobile.spec.ts` (4 tests) on emulated phones: nothing outside the screen, page column inside its padding, targets 44 px, Options and Compare inside the screen (also when the page is scrolled), every lyrics tool, reopening a saved song. **Not tested on a real phone.**
- **Still true on a phone:** separation is heavy. A phone has far less GPU speed and memory than the laptop the timings were measured on; a long song with a big model can fail or the browser can end the tab, and the screen dimming mid-run stops the work (no wake lock is held). Use short songs and the smallest model. Possible next step: hold a screen wake lock during a run.

## 11. Sources

- [timcsy/demucs-web](https://github.com/timcsy/demucs-web) — browser HTDemucs, WebGPU/WASM (MIT)
- [Ryan5453/unblend](https://github.com/Ryan5453/unblend) and [HF artifacts](https://huggingface.co/Ryan5453/unblend)
- [webnn/stem-separator](https://huggingface.co/webnn/stem-separator) — fwd-only HTDemucs ONNX + I/O shapes
- [monteslu/htdemucs-web-onnx](https://huggingface.co/monteslu/htdemucs-web-onnx) — chained mixed-precision HTDemucs
- [audiojs/mel-roformer](https://huggingface.co/audiojs/mel-roformer) — fp16 Mel-Band RoFormer ONNX
- [Acapellas/uvr5-models](https://huggingface.co/Acapellas/uvr5-models), [Politrees/UVR_resources](https://huggingface.co/Politrees/UVR_resources) — MDX-Net ONNX mirrors
- [jarredou/aufr33-viperx-karaoke-melroformer-model](https://huggingface.co/jarredou/aufr33-viperx-karaoke-melroformer-model) — karaoke Mel-Roformer checkpoint
- [Building an AI-Powered Vocal Remover in the Browser](https://dev.to/linmingren/building-an-ai-powered-vocal-remover-in-the-browser-a-deep-technical-dive-29ck) — walkthrough of a similar app
