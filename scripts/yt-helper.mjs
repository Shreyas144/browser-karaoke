#!/usr/bin/env node
/**
 * Optional local helper: lets the Browser Karaoke page use a YouTube link.
 *
 * A web page cannot download YouTube audio by itself (CORS, and YouTube blocks
 * it), so this tiny server runs on YOUR computer, calls yt-dlp, and hands the
 * audio to the page over http://127.0.0.1. Nothing is sent anywhere else.
 *
 *   npm run yt-helper            (needs yt-dlp and ffmpeg on PATH)
 *
 * Endpoints (GET, CORS-limited to the allowed origins below):
 *   /health          → { ok, ytdlp }
 *   /info?v=<id>     → { title, duration, uploader }
 *   /audio?v=<id>    → the audio file (m4a)
 *
 * Environment:
 *   YT_HELPER_PORT     port (default 8787)
 *   YT_HELPER_ORIGINS  extra allowed page origins, comma separated
 *   YT_DLP             path to yt-dlp (default "yt-dlp")
 *   YT_FFMPEG          path to ffmpeg (default "ffmpeg" from PATH)
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.YT_HELPER_PORT ?? 8787);
const HOST = '127.0.0.1';
const YT_DLP = process.env.YT_DLP ?? 'yt-dlp';
// Not "FFMPEG": other tools set that name, often to a folder.
const FFMPEG = process.env.YT_FFMPEG ?? 'ffmpeg';
const MAX_SECONDS = 20 * 60; // the page enforces its own 10-minute limit; this is a safety net
const JOB_TIMEOUT_MS = 5 * 60_000;

const ALLOWED_ORIGINS = [
  /^https:\/\/shreyas144\.github\.io$/i,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
  ...(process.env.YT_HELPER_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')),
];

const ID = /^[\w-]{11}$/;

/** Run a program with an argument array (never through a shell). Resolves with its output. */
function run(cmd, args, { timeoutMs = JOB_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Timed out waiting for yt-dlp.'));
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e.code === 'ENOENT' ? new Error(`"${cmd}" was not found. Install yt-dlp and ffmpeg and put them on PATH.`) : e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ out, err });
      else reject(new Error(lastLine(err) || `${cmd} exited with code ${code}`));
    });
  });
}

function lastLine(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errLine = [...lines].reverse().find((l) => /^ERROR/i.test(l));
  return (errLine ?? lines[lines.length - 1] ?? '').replace(/^ERROR:\s*/i, '').slice(0, 300);
}

let baseArgsPromise = null;
/** Options that matter on some machines: IPv4 only, and a JS runtime for YouTube's player code (newer yt-dlp). */
function baseArgs() {
  baseArgsPromise ??= (async () => {
    const args = ['-4', '--no-playlist', '--no-warnings', '--no-progress'];
    if (process.env.YT_FFMPEG) args.push('--ffmpeg-location', process.env.YT_FFMPEG);
    try {
      const { out } = await run(YT_DLP, ['--help'], { timeoutMs: 20_000 });
      if (out.includes('--js-runtimes')) args.push('--js-runtimes', 'node');
    } catch {
      /* the real error surfaces when a job runs */
    }
    return args;
  })();
  return baseArgsPromise;
}

const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;

async function info(id) {
  const { out } = await run(YT_DLP, [...(await baseArgs()), '--skip-download', '--dump-single-json', watchUrl(id)], { timeoutMs: 60_000 });
  const j = JSON.parse(out);
  return { title: String(j.title ?? ''), duration: Number(j.duration ?? 0), uploader: String(j.uploader ?? j.channel ?? '') };
}

let busy = false;

/** Download the audio of one video into a fresh temp dir. Returns { dir, file }. */
async function fetchAudio(id) {
  const meta = await info(id);
  if (meta.duration > MAX_SECONDS) throw new Error(`That video is ${Math.round(meta.duration / 60)} minutes long (limit ${MAX_SECONDS / 60}).`);
  const dir = await mkdtemp(path.join(tmpdir(), 'bk-yt-'));
  try {
    // YouTube's plain-HTTPS audio URLs often answer 403 here, while the HLS ones (itag 234/233) work; fall back to "best audio".
    await run(YT_DLP, [
      ...(await baseArgs()),
      '-f',
      '234/233/ba/b',
      '-x',
      '--audio-format',
      'm4a',
      '-o',
      path.join(dir, 'audio.%(ext)s'),
      watchUrl(id),
    ]);
    const names = await readdir(dir);
    const name = names.find((n) => n.startsWith('audio.'));
    if (!name) throw new Error('yt-dlp finished but produced no audio file.');
    return { dir, file: path.join(dir, name), meta };
  } catch (e) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin === undefined) return true; // curl, same-machine tools
  if (!ALLOWED_ORIGINS.some((re) => re.test(origin))) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  return true;
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    if (!cors(req, res)) return json(res, 403, { error: 'This page is not allowed to use the helper. Set YT_HELPER_ORIGINS to allow it.' });
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '600' });
      return res.end();
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
    const url = new URL(req.url ?? '/', `http://${HOST}`);

    if (url.pathname === '/health') {
      let ytdlp = '';
      try {
        ytdlp = (await run(YT_DLP, ['--version'], { timeoutMs: 15_000 })).out.trim();
      } catch (e) {
        return json(res, 200, { ok: false, error: e.message });
      }
      try {
        await run(FFMPEG, ['-version'], { timeoutMs: 15_000 });
      } catch {
        return json(res, 200, { ok: false, ytdlp, error: `"${FFMPEG}" was not found. Install ffmpeg and put it on PATH.` });
      }
      return json(res, 200, { ok: true, ytdlp });
    }

    const id = url.searchParams.get('v') ?? '';
    if (!ID.test(id)) return json(res, 400, { error: 'Missing or invalid video id.' });

    if (url.pathname === '/info') return json(res, 200, await info(id));

    if (url.pathname === '/audio') {
      if (busy) return json(res, 429, { error: 'The helper is already working on another video.' });
      busy = true;
      let job = null;
      try {
        console.log(`[${new Date().toLocaleTimeString()}] downloading ${id}`);
        job = await fetchAudio(id);
        const size = (await stat(job.file)).size;
        res.writeHead(200, {
          'Content-Type': 'audio/mp4',
          'Content-Length': size,
          'Cache-Control': 'no-store',
          'X-Title': encodeURIComponent(job.meta.title),
        });
        await new Promise((resolve, reject) => {
          const s = createReadStream(job.file);
          s.on('error', reject);
          res.on('close', resolve);
          s.pipe(res);
        });
        console.log(`[${new Date().toLocaleTimeString()}] sent ${id} (${(size / 1e6).toFixed(1)} MB)`);
      } finally {
        busy = false;
        if (job) await rm(job.dir, { recursive: true, force: true }).catch(() => {});
      }
      return;
    }
    json(res, 404, { error: 'Unknown path.' });
  } catch (e) {
    console.error(`[error] ${e.message}`);
    if (!res.headersSent) json(res, 502, { error: e.message });
    else res.destroy();
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Is the helper already running? (Set YT_HELPER_PORT to use another.)`);
  else console.error(e.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Browser Karaoke YouTube helper listening on http://${HOST}:${PORT}`);
  console.log('Leave this window open while you use YouTube links. Press Ctrl+C to stop.');
  run(YT_DLP, ['--version'], { timeoutMs: 15_000 }).then(
    ({ out }) => console.log(`yt-dlp ${out.trim()} found.`),
    (e) => console.warn(`Warning: ${e.message}`),
  );
  run(FFMPEG, ['-version'], { timeoutMs: 15_000 }).then(
    () => console.log('ffmpeg found.'),
    () => console.warn(`Warning: "${FFMPEG}" was not found. Install ffmpeg and put it on PATH.`),
  );
});
