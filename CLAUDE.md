# Browser Karaoke — notes for Claude

In-browser vocal remover + synced-lyrics karaoke player. Static site for GitHub Pages; model weights from Hugging Face via the `unblend` npm package. Personal use (Shreyas).

Read first: `docs/PLAN.md` (decisions in §1a), `docs/SPIKE_RESULTS.md` (measured speed/quality on this laptop).

## Layout
UI v2 (2026-12-03) turned `mockup/simple-ui.html` into the real app: one field → progress → player + downloads, Simple/Professional options, lyrics card. Vanilla TS, no framework.
- `index.html` + `src/styles.css` — the three views (`#v-add`, `#v-work`, `#v-done`), Options popover, `<dialog id="compare">`. Soft cream/rose theme, light+dark from the system.
- `src/main.ts` — boot, add view (file/drag-drop/YouTube link), the run (`start()`: audio → model → separate → make files), done view (track radios, downloads), keyboard. `window.__karaoke` is the test hook (`state`, `settings`, `engine`, `player`, `result`).
- `src/state.ts` — `settings` (localStorage `bk.settings.v2`), `st` (view, source, decoded audio, result, bench), `engine`, `player`.
- `src/source.ts` — `ensureAudio()`: file/video decode or YouTube via the helper; decoded once, reused by Redo and Compare.
- `src/ui/` — `options.ts` (popover), `compare.ts` (Compare models dialog), `lyricsCard.ts` (auto LRCLIB lookup, Edit panel, tap-sync), `dom.ts`.
- `src/engine/` — `models.ts` (catalogue from unblend's MODEL_ARTIFACTS/MODEL_CONFIGS, precision, `REFERENCE_MINUTES`), `runner.ts` (one reusable Separator; unblend invalidates it on abort/failure), `env.ts`.
- `src/bench/bench.ts` — the runner behind Compare models.
- `src/audio/` — `decode.ts` (44.1 kHz, 10-min cap), `player.ts` (`TrackPlayer`: any number of named tracks, one gain each, started together).
- `src/lyrics/` — `view.ts` (follows a time, fill sweep), `tapsync.ts`, `lrclib.ts`.
- `src/yt/helper.ts` + `scripts/yt-helper.mjs` + `start-youtube-helper.cmd` — optional local YouTube helper (`npm run yt-helper` or double-click the .cmd; yt-dlp + ffmpeg, 127.0.0.1:8787).
- `src/stt/` — "Write the lyrics out" (Whisper via `@huggingface/transformers`, pinned 4.3.2): `worker.ts` (one window in, phrases out; language detection), `client.ts` (worker handle, cache), `write.ts` (walks the vocals in 30 s windows, retries loops). UI is the "Write it out" tab + call-to-action in `ui/lyricsCard.ts`.
- `src/lib/` — pure, unit-tested: WAV, ZIP, mix/SNR, LRC, format, settings, tracks (gains per track), youtube ids, lyrics matching, `stt.ts` (Whisper catalogue, silence scan, window bookkeeping, loop/noise clean-up).
- `mockup/` — the old static prototype. Shreyas wants it kept locally but never pushed: it is in `.gitignore`.

## Rules / gotchas
- Pin `unblend` exactly (currently 1.0.1, which pins onnxruntime-web 1.26.0). Vite needs `optimizeDeps.exclude: ['unblend','onnxruntime-web']` and `worker.format: 'es'`.
- Production has no COOP/COEP headers: `public/coi-serviceworker.min.js` provides isolation (one reload on first visit). `vite preview` intentionally sends no headers so E2E covers that path.
- Decisions from Shreyas (2026-12-02): unblend engine; extra features = synced lyrics ONLY (no key shift/tempo/library/MP3/PWA unless he asks); if slow → let him benchmark every model, no silent fallback; public repo `browser-karaoke`.
- 2026-12-03: default model = smallest (`scnet_small`, 27 MB); UI = the mockup (one field, Simple/Pro options, track player, lyrics on any track). Lyrics come from LRCLIB, the user, or (2026-12-03, he asked for it) Whisper speech-to-text. Whisper means a second onnxruntime-web copy (transformers.js brings 1.31-dev; its asyncify wasm is bundled from `node_modules/@huggingface/transformers/node_modules/onnxruntime-web`, so that path must exist) and it is weak on Malayalam singing; the UI says so. transformers.js cannot detect the language (it silently assumes English), so `worker.ts` asks the model itself.
- YouTube needs the local helper (a static page cannot fetch YouTube audio). The page talks to `http://127.0.0.1:8787`; E2E mocks it with `context.route`. yt-dlp quirks on his machine: `-4`, `--js-runtimes node`, HLS format 234 (see memory `reference_video_analysis_toolchain`).
- Per-run settings are snapshotted at `start()`; the Done page describes the run, not the current Options. Redo frees the previous result first (long songs are hundreds of MB per track).
- Run node tooling (vitest, playwright, vite) from PowerShell: Git Bash `cd /c/...` makes vitest fail with "Cannot read properties of undefined (reading 'config')".
- Tests: `npm test` (Vitest, `tests/unit`), `npm run fixtures` then `npm run e2e` (Playwright, headless Edge = real Iris Xe GPU; 13 tests, the write-out one downloads the 165 MB "Fast" Whisper model), `npm run e2e:live` (real YouTube through the real helper + real LRCLIB; needs internet, yt-dlp, ffmpeg), `npm run bench` (all models, ~1.1 GB download; drives the Compare dialog). Check mains power before quoting speed numbers.
- `BENCH_SAVE_AUDIO=1 npm run bench` also writes `listen/<model>_karaoke.wav` + `_vocals.wav` (gitignored) and `listen/index.html` plays them side by side; its JSON goes to `docs/bench/<date>-<backend>-audio/` so Phase 0 numbers are not overwritten. Set `BENCH_TIMEOUT_MIN=90` on battery (SCNet XL took 15 min for 30 s).
- `npm run bench:songs` runs every model on a 30 s clip (default from 1:00) of each audio file in `data/` (gitignored, his real songs) and saves `listen/<song-slug>/<model>_karaoke.wav` + `_vocals.wav` + `original_clip.wav` (all gitignored; `listen/` is ignored entirely). Unscored, no ground truth. `npm run bench` now runs only the fixture spec (`all-models`).
- Never start a second dev server if one is running on 5173; tests use preview on 4173.
