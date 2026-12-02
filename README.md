# Browser Karaoke

Removes the vocals from a song **inside your browser** and lets you sing along with synced lyrics. Nothing is uploaded: the song is decoded and separated on your own GPU (WebGPU) or CPU (WASM). Only the neural-network weights are downloaded, once, from Hugging Face.

For personal use with songs you own.

## Features

- Drop in mp3 / m4a / flac / wav / ogg (up to 10 minutes).
- Six separation models to choose from (via [unblend](https://github.com/Ryan5453/unblend)), from 27 MB to 474 MB.
- **Test all models**: runs a short clip of your song through each model on your machine, shows download / compile / separation time and speed, and lets you listen to each result before choosing.
- Live progress bar with elapsed time, time left and speed, and a Cancel button.
- Player with **Vocals** slider (0 % = karaoke, raise it for a guide vocal), music and volume sliders, seek, keyboard shortcuts (<kbd>Space</kbd> play/pause, <kbd>←</kbd>/<kbd>→</kbd> ±5 s).
- Download the karaoke track, the vocals, or the current mix as WAV.
- **Synced lyrics**: load or paste an `.lrc` file, search [LRCLIB](https://lrclib.net), or **tap to sync** your own (press Space as each line starts, save as `.lrc`). Click a line to jump there, nudge timing ±0.1 s, full-screen lyrics.
- Models are cached in the browser after the first download.

## Use it

Open the GitHub Pages site in **desktop Edge or Chrome** (they have WebGPU). Firefox/Safari fall back to the much slower CPU path.

1. Choose a song.
2. Pick a model. Not sure? Press **Test all models…** first.
3. Press **Make karaoke**, wait for the progress bar, then press play.

How long it takes (Intel Iris Xe laptop GPU, plugged in, 4-minute song): HTDemucs about 3 min, SCNet Small about 5 min, Mel-Band RoFormer about 11 min. Full table: [docs/SPIKE_RESULTS.md](docs/SPIKE_RESULTS.md).

## Develop

```bash
npm install
npm run dev          # http://localhost:5173 (sends COOP/COEP headers itself)
npm test             # unit tests (Vitest)
npm run fixtures     # builds tests/fixtures/*.wav (Windows text-to-speech voice + synthetic band)
npm run e2e          # build + Playwright end-to-end tests in headless Edge (downloads a 27 MB model)
npm run bench        # build + benchmark every model on this machine (~1.1 GB download, tens of minutes)
```

`npm run e2e` and `npm run bench` need the fixtures (`npm run fixtures`) and Microsoft Edge installed. Headless Edge uses the real GPU, so the numbers are real hardware numbers. Plug the laptop in: on battery it can be several times slower.

## Deploy to GitHub Pages

The repo includes [.github/workflows/deploy.yml](.github/workflows/deploy.yml), which tests, builds and publishes `dist/` on every push to `main`.

1. Create an empty **public** repository on GitHub named `browser-karaoke`. Add no README or licence.
2. In this folder:
   ```bash
   git add -A
   git commit -m "Browser Karaoke v1"
   git remote add origin https://github.com/<your-user>/browser-karaoke.git
   git push -u origin main
   ```
3. On GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. The **Actions** tab shows the deploy. The site appears at `https://<your-user>.github.io/browser-karaoke/`.

The build uses a relative base path, so any repo name works.

## How it works

```
file → decodeAudioData (44.1 kHz) → unblend Separator (Web Workers)
        STFT → ONNX model on WebGPU/WASM (onnxruntime-web 1.26) → iSTFT → overlap-add
     → stems → instrumental = all non-vocal stems summed; vocals kept for the slider
     → Web Audio player (two synced tracks) + lyrics view
```

- Model files come from the Hugging Face repo [Ryan5453/unblend](https://huggingface.co/Ryan5453/unblend), pinned to an immutable revision, and are stored in Cache Storage (`unblend-models`).
- GitHub Pages cannot send the COOP/COEP headers that WASM threads need, so [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker) adds them. The page reloads once on the first visit.
- More detail: [docs/PLAN.md](docs/PLAN.md), measured results in [docs/SPIKE_RESULTS.md](docs/SPIKE_RESULTS.md).

## Credits and licences

- App code: MIT.
- [unblend](https://github.com/Ryan5453/unblend) (MIT) and [ONNX Runtime Web](https://onnxruntime.ai/) (MIT).
- Model weights keep their own terms, shown in the app after each run: HTDemucs from Meta's [demucs](https://github.com/facebookresearch/demucs); Mel-Band RoFormer (Kim) MIT; others as listed by unblend.
- Lyrics search: [LRCLIB](https://lrclib.net).
