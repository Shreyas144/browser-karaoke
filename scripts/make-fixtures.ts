/**
 * Builds test audio with a KNOWN answer:
 *   tests/fixtures/inst.wav  synthetic instrumental (drums, bass, chords)
 *   tests/fixtures/vocal.wav a human voice (Windows SAPI text-to-speech; synthetic fallback elsewhere)
 *   tests/fixtures/mix.wav   inst + vocal  ← the "song" fed to the app
 *   tests/fixtures/song.lrc  timed lines for the lyrics tests
 * Because inst.wav is known, the E2E test can measure how much vocal a model
 * removed (SNR of the app's instrumental vs inst.wav). Speech is not singing,
 * so treat the numbers as a pipeline check, not a quality ranking.
 *
 * Run: node --experimental-strip-types scripts/make-fixtures.ts
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeWav, encodeWav16 } from '../src/lib/wav.ts';
import { rms } from '../src/lib/mix.ts';

const SR = 44100;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'tests', 'fixtures');
mkdirSync(outDir, { recursive: true });

const TEXT = [
  'This is a test of the browser karaoke maker.',
  'The voice you hear should disappear from the music.',
  'Drums, bass and chords should stay exactly where they are.',
  'If you can still hear me clearly, the model did not work.',
  'Sing along now, the stage is yours.',
  'One more line, so the clip is long enough to measure.',
];

function ttsWindows(path: string): boolean {
  if (process.platform !== 'win32') return false;
  const ps = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(${SR}, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile('${path.replace(/'/g, "''")}', $fmt)
$s.Rate = -1
${TEXT.map((t) => `$s.Speak('${t.replace(/'/g, "''")}'); $s.Speak(' ')`).join('\n')}
$s.Dispose()`;
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'pipe' });
    return existsSync(path);
  } catch (e) {
    console.warn('SAPI TTS failed, using synthetic voice:', (e as Error).message.split('\n')[0]);
    return false;
  }
}

/** Fallback "voice": harmonic tone with vibrato and a moving formant, phrases with gaps. */
function syntheticVoice(seconds: number): Float32Array {
  const n = Math.floor(seconds * SR);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const phrase = t % 4;
    const env = phrase < 3 ? Math.sin((Math.PI * phrase) / 3) ** 0.5 : 0;
    const f0 = 180 + 40 * Math.sin(2 * Math.PI * 0.25 * t) + 5 * Math.sin(2 * Math.PI * 5.5 * t);
    phase += (2 * Math.PI * f0) / SR;
    let s = 0;
    for (let h = 1; h <= 12; h++) {
      const fh = f0 * h;
      const formant = Math.exp(-(((fh - (700 + 300 * Math.sin(t * 3))) / 400) ** 2)) + 0.6 * Math.exp(-(((fh - 2200) / 500) ** 2));
      s += (Math.sin(phase * h) / h) * (0.2 + formant);
    }
    out[i] = env * s * 0.3;
  }
  return out;
}

function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stereo synthetic band at 100 bpm: kick, snare, hats, bass, chord pad. */
function instrumental(seconds: number): [Float32Array, Float32Array] {
  const n = Math.floor(seconds * SR);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rnd = mulberry32(7);
  const beat = 60 / 100;
  const midi = (m: number) => 440 * 2 ** ((m - 69) / 12);
  const chords = [
    [57, 60, 64], // Am
    [53, 57, 60], // F
    [48, 52, 55], // C
    [55, 59, 62], // G
  ];
  const bassNotes = [45, 41, 36, 43];
  let hpPrev = 0;
  let hpOut = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const b = t / beat;
    const inBeat = (b % 1) * beat;
    const bar = Math.floor(b / 4) % 4;
    // kick on every beat
    const k = inBeat < 0.25 ? Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-inBeat * 30)) * inBeat) * Math.exp(-inBeat * 14) : 0;
    // snare on beats 2 and 4
    const beatIdx = Math.floor(b) % 4;
    const sn = (beatIdx === 1 || beatIdx === 3) && inBeat < 0.2 ? (rnd() * 2 - 1) * Math.exp(-inBeat * 25) * 0.5 : 0;
    // hats on 8ths (high-passed noise)
    const in8 = (b * 2) % 1 * (beat / 2);
    const noise = rnd() * 2 - 1;
    hpOut = 0.92 * (hpOut + noise - hpPrev);
    hpPrev = noise;
    const hh = in8 < 0.05 ? hpOut * Math.exp(-in8 * 90) * 0.25 : 0;
    // bass: root note, plucky
    const bf = midi(bassNotes[bar]);
    const bassEnv = Math.exp(-inBeat * 3);
    const bass = (Math.sin(2 * Math.PI * bf * t) + 0.3 * Math.sin(4 * Math.PI * bf * t)) * bassEnv * 0.35;
    // pad: chord with a few harmonics, slow attack per bar
    const inBar = (b % 4) * beat;
    const padEnv = Math.min(1, inBar / 0.3) * 0.12;
    let padL = 0;
    let padR = 0;
    chords[bar].forEach((m, j) => {
      const f = midi(m + 12);
      const v = Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(4 * Math.PI * f * t * 1.001) + 0.25 * Math.sin(6 * Math.PI * f * t);
      padL += v * (j === 0 ? 0.8 : 0.5);
      padR += v * (j === 2 ? 0.8 : 0.5);
    });
    const drums = k * 0.8 + sn;
    L[i] = drums + hh * 0.7 + bass + padL * padEnv;
    R[i] = drums + hh * 1.0 + bass + padR * padEnv;
  }
  return [L, R];
}

const ttsPath = join(outDir, 'tts.wav');
let voice: Float32Array;
let voiceKind: string;
if (ttsWindows(ttsPath)) {
  const d = decodeWav(readFileSync(ttsPath).buffer as ArrayBuffer);
  if (d.sampleRate !== SR) throw new Error(`TTS came back at ${d.sampleRate} Hz`);
  voice = d.channels[0];
  voiceKind = 'Windows SAPI text-to-speech';
} else {
  voice = syntheticVoice(40);
  voiceKind = 'synthetic harmonic voice';
}

const lead = 1.0; // seconds of music before the voice starts
const seconds = Math.max(40, Math.ceil(voice.length / SR + lead + 1));
const [iL, iR] = instrumental(seconds);
const n = iL.length;
const vL = new Float32Array(n);
const off = Math.floor(lead * SR);
for (let i = 0; i < voice.length && off + i < n; i++) vL[off + i] = voice[i];

// Scale so the voice is as loud as the band while it sings (≈ 0 dB vocal-to-music ratio),
// then normalise the mix to a safe peak.
const voiced = vL.subarray(off, off + voice.length);
const vScale = rms([iL, iR]) / Math.max(1e-6, rms([voiced]));
for (let i = 0; i < n; i++) vL[i] *= vScale;
const vR = vL.slice();
const mix: [Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n)];
let pk = 0;
for (let i = 0; i < n; i++) {
  mix[0][i] = iL[i] + vL[i];
  mix[1][i] = iR[i] + vR[i];
  pk = Math.max(pk, Math.abs(mix[0][i]), Math.abs(mix[1][i]));
}
const norm = 0.89 / pk;
for (const ch of [iL, iR, vL, vR, mix[0], mix[1]]) for (let i = 0; i < n; i++) ch[i] *= norm;

writeFileSync(join(outDir, 'inst.wav'), Buffer.from(encodeWav16([iL, iR], SR)));
writeFileSync(join(outDir, 'vocal.wav'), Buffer.from(encodeWav16([vL, vR], SR)));
writeFileSync(join(outDir, 'mix.wav'), Buffer.from(encodeWav16(mix, SR)));

// Rough line timings (evenly spread over the spoken part) for lyric-display tests.
const spoken = voice.length / SR;
const lrc = TEXT.map((t, i) => {
  const s = lead + (spoken * i) / TEXT.length;
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = (s % 60).toFixed(2).padStart(5, '0');
  return `[${mm}:${ss}]${t}`;
}).join('\n');
writeFileSync(join(outDir, 'song.lrc'), `[ti:Fixture]\n[ar:Test]\n${lrc}\n`);

console.log(`fixtures: ${seconds} s, voice = ${voiceKind} (${spoken.toFixed(1)} s), written to ${outDir}`);
