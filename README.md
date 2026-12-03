# Browser Karaoke

Removes the vocals from a song **inside your browser** and lets you sing along with synced lyrics. Nothing is uploaded: the song is decoded and separated on your own GPU (WebGPU) or CPU (WASM). Only the neural-network weights are downloaded, once, from Hugging Face.

For personal use with songs you own.

## Features

- **One field.** Drop an audio or video file, or paste a YouTube link, press **Next**. Then a progress page, then a page with the player and the downloads. **Redo** runs it again with other options; **Start over** takes another song.
- Mp3 / m4a / flac / wav / ogg audio, and the sound of mp4 / webm / mov videos (up to 10 minutes).
- **Simple and Professional options** (top right). Simple: three models (Small, Balanced, Best quality) and Normal or Better quality; the smallest model (27 MB) is the default. Professional: all six models ([unblend](https://github.com/Ryan5453/unblend)), GPU or CPU, fp16 or fp32, 1/2/4 quality passes, how the karaoke track is built, a little vocal left in as a guide voice, and saving every instrument on its own.
- **Listen to every track** before you download: original, karaoke, vocals only, a custom vocal level, and (Professional, models that split instruments) drums, bass, guitar, piano or the rest on their own.
- **Lyrics that follow the song.** The song is looked up on [LRCLIB](https://lrclib.net) by its file name or video title (only that text is sent), and the current line is highlighted on whichever track is playing. Click a line to jump there. **Edit** lets you search by hand, paste lyrics or an `.lrc` file, **tap to sync** your own (Space as each line starts, save as `.lrc`), nudge the timing and go full screen.
- **Write the lyrics out from the vocals.** When no lyrics are found (or whenever you like: Edit → **Write it out**), [Whisper](https://github.com/openai/whisper) listens to the separated vocals, window by window, and writes timed lines that appear in the player as they are found. It works in the browser, picks the language itself (or you choose), and comes in three sizes: Fast (about 165 MB), Better (about 410 MB) and Best (about 565 MB), plus a 27 MB engine file, downloaded once. See [how accurate it is](#how-accurate-is-write-it-out) before relying on it.
- **Your songs are kept for one day.** A finished song is saved in this browser (IndexedDB) and listed on the first page under **Your recent songs**, with the time left. **Open** brings it back with its tracks, run details and lyrics, no new separation. It deletes itself 24 hours after it was made (checked when the site opens, every minute while it is open, and when you come back to the tab); you can also remove one (×), **Delete all**, or press **Remove now** on the Done page. Up to 8 songs and 2 GB; a new one pushes out the oldest. Turn it off under Options → Saved songs. Nothing leaves your computer, and clearing the browser's site data removes it too.
- **Downloads** as WAV: karaoke track, vocals only, a custom mix, and a zip with one WAV per instrument.
- **Compare models** (Options → Professional → Tools): runs a short clip of your song through the models you pick, shows download and separation speed, and lets you listen to each result and choose.
- **Works on a phone's screen.** The layout fits narrow screens (down to 320 px), controls are finger-sized, and Options opens as a sheet with a Done button. See [on a phone](#on-a-phone) before relying on it.
- Live progress with time left, a Cancel button, and soft light and dark themes that follow your system.
- Models are cached in the browser after the first download.

## Use it

Open the GitHub Pages site in **desktop Edge or Chrome** (they have WebGPU). Firefox/Safari fall back to the much slower CPU path.

1. Drop a song (or a video, or paste a YouTube link) and press **Next**.
2. Wait for the progress bar. The first run downloads the model.
3. Play the tracks, sing along with the lyrics, download what you want.

How long it takes (Intel Iris Xe laptop GPU, plugged in, 4-minute song): HTDemucs about 3 min, SCNet Small about 5 min, Mel-Band RoFormer about 11 min. Full table: [docs/SPIKE_RESULTS.md](docs/SPIKE_RESULTS.md).

### On a phone

The page is laid out for phones and tested in phone emulation (320, 360 and 390 px wide, with touch), not yet on a real phone. The vocal removal itself is the heavy part: a phone's GPU and memory are far weaker than a laptop's, so use short songs and the smallest model (the default), keep the screen on while it works (the page does not hold the screen awake, and a dimmed screen pauses the job), and expect the browser to end the tab if a big model runs out of memory. Chrome on Android has WebGPU; other mobile browsers may fall back to the much slower CPU path. The YouTube helper runs on a computer, so YouTube links only work when the page and the helper are on the same machine.

### YouTube links (optional local helper)

A web page cannot download YouTube audio by itself (YouTube blocks it, and browsers forbid reading another site's data), so a YouTube link needs a small helper running on **your own computer**. It uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [ffmpeg](https://ffmpeg.org/), which must be installed and on your PATH, and [Node.js](https://nodejs.org).

1. Start it: double-click **`start-youtube-helper.cmd`** (Windows), or run `npm run yt-helper`. Leave the window open; it listens on `http://127.0.0.1:8787`.
2. Paste the link on the site. The field says "the helper is running" when it can reach it (and tells you if yt-dlp or ffmpeg is missing).
3. Press **Next**. The helper downloads the audio, the page does the rest.

The helper only answers pages from this site (and localhost), only on your computer, and only fetches the one video you ask for. Set `YT_HELPER_ORIGINS=https://your-site.example` if you host the page elsewhere, `YT_HELPER_PORT` for another port, `YT_DLP` / `YT_FFMPEG` for tools that are not on PATH. Chrome and Edge may ask once whether the site may connect to devices on your network: allow it.

Without the helper, save the audio yourself (any tool) and drop the file instead.

`npm run e2e:live` checks the whole chain against the real YouTube, the real helper and the real LRCLIB (needs internet; the normal tests mock them).

### How accurate is "Write it out"?

Measured on this project's own material (Whisper in the browser, WebGPU, Iris Xe laptop):

| Material | Result |
|---|---|
| Clear English speech over music (test fixture) | Every line right, times within about half a second, all three sizes behave. |
| A real English pop song from YouTube (smallest size, "Fast") | 43 timed lines against 47 real ones; about 89 % of the real lyrics' words were found. Good enough to sing along to, not perfect. |
| Two real Malayalam film songs | **Not usable.** Whisper does not know Malayalam singing: forcing Malayalam gives made-up characters; automatic detection often hears Tamil and writes the sounds in Tamil letters (readable but not the real words), and sometimes hears English and invents sentences. Even the Best size does this. |

So: use it for English and other widely used languages, expect to proofread, and for Malayalam and similar songs prefer LRCLIB, pasting your own lyrics, or tap-sync. The app says the same next to the button. Whisper also makes up text over long instrumental stretches, so the writer skips silence, drops looping text and retries a window that loops.

### What is not included

- Key change, tempo change, a permanent song library (songs are kept one day only), MP3 export: not asked for.

## Develop

```bash
npm install
npm run dev          # http://localhost:5173 (sends COOP/COEP headers itself)
npm test             # unit tests (Vitest)
npm run fixtures     # builds tests/fixtures/*.wav (Windows text-to-speech voice + synthetic band)
npm run e2e          # build + Playwright end-to-end tests in headless Edge (downloads a 27 MB model and a 165 MB speech model, runs several separations)
npm run bench        # build + benchmark every model on this machine (~1.1 GB download, tens of minutes)
npm run yt-helper    # the optional YouTube helper (see above)
npm run e2e:live     # real YouTube + real LRCLIB through the real helper (internet, yt-dlp, ffmpeg)
```

`npm run e2e` and `npm run bench` need the fixtures (`npm run fixtures`) and Microsoft Edge installed. Headless Edge uses the real GPU, so the numbers are real hardware numbers. Plug the laptop in: on battery it can be several times slower. The E2E tests replace LRCLIB and the YouTube helper with local mocks.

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
file / video / YouTube audio → decodeAudioData (44.1 kHz) → unblend Separator (Web Workers)
        STFT → ONNX model on WebGPU/WASM (onnxruntime-web 1.26) → iSTFT → overlap-add
     → stems → karaoke = song minus the vocal stem (or the other stems added up, for BS-RoFormer)
     → Web Audio player: original + karaoke + vocals (+ each instrument) started together,
       one gain per track, so switching track is instant
     → lyrics (LRCLIB, your own, or written out by Whisper from the vocals) follow the player's clock
```

- "Write it out" runs [Whisper](https://huggingface.co/onnx-community) (ONNX weights from `onnx-community/whisper-*`) through [Transformers.js](https://huggingface.co/docs/transformers.js) in its own worker, on 30-second windows of the separated vocals. Transformers.js ships its own onnxruntime-web, so the build contains two copies of the runtime. Its files are kept in Cache Storage (`transformers-cache`); Options → Professional → Delete downloaded models removes them too.
- The one-day library stores each song's tracks as 16-bit WAV files in IndexedDB (`bk-library`, a `songs` store for the records and a `blobs` store for the audio), with the lyrics. Expired songs are removed when the site opens, once a minute while it is open, and when the tab becomes visible again. Browsers do not run page code while the site is closed, so a song that expires then goes at the next visit.
- Model files come from the Hugging Face repo [Ryan5453/unblend](https://huggingface.co/Ryan5453/unblend), pinned to an immutable revision, and are stored in Cache Storage (`unblend-models`).
- GitHub Pages cannot send the COOP/COEP headers that WASM threads need, so [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker) adds them. The page reloads once on the first visit.
- More detail: [docs/PLAN.md](docs/PLAN.md), measured results in [docs/SPIKE_RESULTS.md](docs/SPIKE_RESULTS.md).

## Credits and licences

- App code: MIT.
- [unblend](https://github.com/Ryan5453/unblend) (MIT), [ONNX Runtime Web](https://onnxruntime.ai/) (MIT), [Transformers.js](https://github.com/huggingface/transformers.js) (Apache-2.0) and [Whisper](https://github.com/openai/whisper) (MIT, OpenAI).
- Model weights keep their own terms, shown in the app after each run: HTDemucs from Meta's [demucs](https://github.com/facebookresearch/demucs); Mel-Band RoFormer (Kim) MIT; others as listed by unblend.
- Lyrics search: [LRCLIB](https://lrclib.net).
