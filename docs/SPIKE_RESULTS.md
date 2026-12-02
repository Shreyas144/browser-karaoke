# Phase 0 results — every model on this laptop

Measured 2026-12-02 with `npm run bench` (raw data: [docs/bench/2026-12-02-auto/](bench/2026-12-02-auto/)).

## Setup

| | |
|---|---|
| Machine | i7-11370H, Intel Iris Xe (WebGPU reports `intel · gen-12lp`, `shader-f16` available), 15.8 GB RAM, Windows 11 |
| Power | Mains (AC) before and after every model |
| Browser | Microsoft Edge 158 headless via Playwright (headless Edge uses the real GPU on this machine) |
| App path | The app's own **Test all models** mode, production build, served without COOP/COEP so the service-worker isolation path was used (WASM threads available) |
| Settings | Precision auto (= fp16 for every model, since `shader-f16` exists), run on Auto (all ran on WebGPU), Quality Normal (1 shift) |
| Clip | 30 s, starting at 0:05 of `tests/fixtures/mix.wav` |
| Model download | Fresh browser profile per model, so download times are real network times from Hugging Face (≈1.8–3 MB/s on this Wi-Fi) |

**The test song is not real music.** `npm run fixtures` mixes a synthetic band (drums, bass, chord pad) with a **spoken** Windows text-to-speech voice at about the same loudness. Because the true instrumental is known, the bench can score how much voice each model removed (SNR of the karaoke track against the true instrumental, higher is better). Speech and synthetic tones are not what these models were trained on, so treat the quality columns as "does it work and roughly how well", not as a ranking for real songs. Listen to your own songs in **Test all models** before choosing.

## Results (GPU, WebGPU)

| Model | Download | Compile | Separate 30 s | Speed | 4-min song ≈ | Karaoke SNR: song − vocals | Karaoke SNR: summed stems | Vocal SNR |
|---|---|---|---|---|---|---|---|---|
| HTDemucs 6-stem | 56 MB, 18 s | 4.2 s | 17.6 s | **1.71×** | **2.3 min** | 16.7 dB | 5.6 dB | 15.1 dB |
| HTDemucs | 85 MB, 47 s | 4.8 s | 24.5 s | **1.23×** | **3.3 min** | 17.0 dB | 10.5 dB | 15.4 dB |
| SCNet Small | 27 MB, 9 s | 2.6 s | 38.9 s | 0.77× | 5.2 min | **22.5 dB** | 21.9 dB | 20.9 dB |
| Mel-Band RoFormer (Kim) | 474 MB, 136 s | 3.8 s | 83.5 s | 0.36× | 11 min | 16.4 dB | (same: other = song − vocals) | 14.8 dB |
| BS-RoFormer 6-stem | 351 MB, 198 s | 5.8 s | 120.5 s | 0.25× | 16 min | 18.1 dB | **25.4 dB** | 16.5 dB |
| SCNet XL | 115 MB, 38 s | 3.1 s | 404.8 s | 0.07× | 54 min | **25.6 dB** | 25.4 dB | **24.0 dB** |

- Speed = seconds of audio separated per second of work (1.0× = as long as the song). "4-min song ≈" is 240 s ÷ speed, separation only (download and compile happen once / once per page load).
- Doing nothing (the original mix) scores 1.6 dB, so every model removed a lot of the voice (+15 to +24 dB).
- "Song − vocals" SNR equals vocal SNR + 1.6 dB exactly (the leftover is precisely the vocal stem's error), so it was computed from the vocal score rather than re-run.

## Run-to-run variation

The same SCNet Small job on the full 40 s fixture took 47, 49, 54 and 59 s in four separate runs today (0.68×–0.85×). On 15 s clips it ran 0.45–0.5×: short clips are padded to the model's fixed segment length, so they cost more per second than whole songs. Expect full songs to run at or a little better than the 30 s numbers above. From earlier work on this laptop: on battery it can be 4–6× slower; long jobs also throttle.

## CPU (WASM) comparison

Same clip, `BENCH_BACKEND=wasm` (4 WASM threads via the service-worker isolation; raw data: [docs/bench/2026-12-02-wasm/](bench/2026-12-02-wasm/)). This run used the new "song − vocals" default, and its measured karaoke SNR matches the value derived above (HTDemucs 17.0 dB).

| Model | Separate 30 s | Speed | 4-min song ≈ | vs GPU |
|---|---|---|---|---|
| HTDemucs | 71.3 s | 0.42× | 9.5 min | GPU 2.9× faster |
| SCNet Small | 64.7 s | 0.46× | 8.6 min | GPU 1.7× faster |

So the CPU fallback is usable for these two models on this laptop (under 10 minutes per song), just slower. The GPU-only models (SCNet XL, BS-RoFormer) cannot run on CPU at all.

## Decisions taken from these numbers

1. **Default model stays HTDemucs.** It is the fastest practical model here (about 3 minutes for a 4-minute song) and is the most widely used of the six on real music. HTDemucs 6-stem is faster still but its summed stems lost the synthetic pad badly (5.6 dB).
2. **Karaoke track = "song minus vocals" by default** ("Auto" in Advanced settings). It beat summing the instrument stems for HTDemucs (+6.5 dB), HTDemucs 6-stem (+11 dB) and both SCNets, so no instrument goes missing. The one exception is **BS-RoFormer**, whose summed stems scored 7 dB better, so Auto uses stems for it. Both modes stay selectable.
3. **No model is hidden.** Per Shreyas's decision 3, slow models stay in the list with their sizes; the model cards show the measured speed once a test or a run has happened in that browser. SCNet XL (≈54 min per song here) is labelled "very slow on a laptop GPU".
4. Worth trying on real songs when quality matters more than time: **SCNet Small** (cleanest in this test, ~5 min per song, tiny download) and **Mel-Band RoFormer** (trained on singing; ~11 min).

## Not measured

- Real songs. No copyrighted audio was used; quality on real music has to be judged by ear in **Test all models**.
- The `shifts` "Better/Best" quality options (their cost is linear: 2× and 4× the time).
- Firefox/Safari, other GPUs, battery power.
