# Browser Karaoke — notes for Claude

In-browser vocal remover + synced-lyrics karaoke player. Static site for GitHub Pages; model weights from Hugging Face via the `unblend` npm package. Personal use (Shreyas).

Read first: `docs/PLAN.md` (decisions in §1a), `docs/SPIKE_RESULTS.md` (measured speed/quality on this laptop).

## Layout
- `src/main.ts` — all UI wiring (vanilla TS, no framework). `window.__karaoke` is the test hook.
- `src/engine/` — `models.ts` (catalogue from unblend's MODEL_ARTIFACTS/MODEL_CONFIGS, precision resolution), `runner.ts` (one reusable Separator; unblend invalidates it on abort/failure), `env.ts` (WebGPU/shader-f16/isolation/cache/battery).
- `src/bench/bench.ts` — "Test all models" runner.
- `src/audio/` — decode (44.1 kHz, 10-min cap), two-track Web Audio player.
- `src/lyrics/` — LRC view, tap-to-sync state machine, LRCLIB client.
- `src/lib/` — pure, unit-tested: WAV, mix/SNR, LRC, formatting.

## Rules / gotchas
- Pin `unblend` exactly (currently 1.0.1, which pins onnxruntime-web 1.26.0). Vite needs `optimizeDeps.exclude: ['unblend','onnxruntime-web']` and `worker.format: 'es'`.
- Production has no COOP/COEP headers: `public/coi-serviceworker.min.js` provides isolation (one reload on first visit). `vite preview` intentionally sends no headers so E2E covers that path.
- Decisions from Shreyas (2026-12-02): unblend engine; extra features = synced lyrics ONLY (no key shift/tempo/library/MP3/PWA unless he asks); if slow → let him benchmark every model, no silent fallback; public repo `browser-karaoke`.
- Tests: `npm test` (Vitest, `tests/unit`), `npm run fixtures` then `npm run e2e` (Playwright, headless Edge = real Iris Xe GPU), `npm run bench` (all models, ~1.1 GB download). Check mains power before quoting speed numbers.
- `BENCH_SAVE_AUDIO=1 npm run bench` also writes `listen/<model>_karaoke.wav` + `_vocals.wav` (gitignored) and `listen/index.html` plays them side by side; its JSON goes to `docs/bench/<date>-<backend>-audio/` so Phase 0 numbers are not overwritten. Set `BENCH_TIMEOUT_MIN=90` on battery (SCNet XL took 15 min for 30 s).
- `npm run bench:songs` runs every model on a 30 s clip (default from 1:00) of each audio file in `data/` (gitignored, his real songs) and saves `listen/<song-slug>/<model>_karaoke.wav` + `_vocals.wav` + `original_clip.wav` (all gitignored; `listen/` is ignored entirely). Unscored, no ground truth. `npm run bench` now runs only the fixture spec (`all-models`).
- Never start a second dev server if one is running on 5173; tests use preview on 4173.
