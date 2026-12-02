import { describe, expect, it } from 'vitest';
import { decodeWav, encodeWav16 } from '../../src/lib/wav';
import { buildKaraoke, deinterleave, mixWithVocals, peak, rms, snrDb, splitKaraoke, subtractVocals } from '../../src/lib/mix';
import { activeLineIndex, formatStamp, looksLikeLrc, parseLrc, plainToLines, toLrc } from '../../src/lib/lrc';
import {
  baseName,
  estimateRemainingMs,
  formatBytes,
  formatClock,
  formatDuration,
  guessQueryFromFileName,
  realtimeFactor,
} from '../../src/lib/format';
import { TapSync } from '../../src/lyrics/tapsync';

describe('wav', () => {
  it('round-trips 16-bit stereo within quantisation error', () => {
    const n = 1000;
    const l = new Float32Array(n).map((_, i) => Math.sin(i / 10) * 0.8);
    const r = new Float32Array(n).map((_, i) => Math.cos(i / 7) * 0.5);
    const buf = encodeWav16([l, r], 44100);
    expect(buf.byteLength).toBe(44 + n * 4);
    const d = decodeWav(buf);
    expect(d.sampleRate).toBe(44100);
    expect(d.channels).toHaveLength(2);
    for (let i = 0; i < n; i++) {
      expect(Math.abs(d.channels[0][i] - l[i])).toBeLessThan(1 / 16000);
      expect(Math.abs(d.channels[1][i] - r[i])).toBeLessThan(1 / 16000);
    }
  });

  it('clamps out-of-range and NaN samples', () => {
    const d = decodeWav(encodeWav16([new Float32Array([2, -2, NaN, 0.5])], 8000));
    expect(d.channels[0][0]).toBeCloseTo(1, 3);
    expect(d.channels[0][1]).toBe(-1);
    expect(d.channels[0][2]).toBe(0);
  });

  it('rejects mismatched channel lengths and non-WAV data', () => {
    expect(() => encodeWav16([new Float32Array(2), new Float32Array(3)], 44100)).toThrow();
    expect(() => decodeWav(new ArrayBuffer(64))).toThrow(/RIFF/);
  });
});

describe('mix', () => {
  it('deinterleaves', () => {
    const [l, r] = deinterleave(new Float32Array([1, 2, 3, 4, 5, 6]));
    expect([...l]).toEqual([1, 3, 5]);
    expect([...r]).toEqual([2, 4, 6]);
  });

  it('sums every non-vocal stem into the instrumental', () => {
    const stems = {
      drums: new Float32Array([0.1, 0.2, 0.1, 0.2]),
      bass: new Float32Array([0.3, 0.3, 0.3, 0.3]),
      other: new Float32Array([0.0, 0.1, 0.0, 0.1]),
      vocals: new Float32Array([0.5, -0.5, 0.5, -0.5]),
    };
    const { instrumental, vocals, instrumentalStems } = splitKaraoke(stems);
    expect(instrumentalStems.sort()).toEqual(['bass', 'drums', 'other']);
    expect(instrumental[0][0]).toBeCloseTo(0.4);
    expect(instrumental[1][0]).toBeCloseTo(0.6);
    expect([...vocals[1]]).toEqual([-0.5, -0.5]);
  });

  it('builds the instrumental by subtraction or by summing stems', () => {
    const stems = {
      drums: new Float32Array([0.1, 0.1]),
      other: new Float32Array([0.2, 0.2]),
      vocals: new Float32Array([0.3, 0.4]),
    };
    const mix = [new Float32Array([1.0]), new Float32Array([2.0])];
    const sub = buildKaraoke(stems, mix, 'subtract');
    expect(sub.instrumental[0][0]).toBeCloseTo(0.7);
    expect(sub.instrumental[1][0]).toBeCloseTo(1.6);
    const sum = buildKaraoke(stems, mix, 'stems');
    expect(sum.instrumental[0][0]).toBeCloseTo(0.3);
    // mono mix is used for both channels
    expect(subtractVocals([new Float32Array([1])], [new Float32Array([0.25]), new Float32Array([0.5])]).map((c) => c[0])).toEqual([0.75, 0.5]);
  });

  it('fails loudly without a vocal stem', () => {
    expect(() => splitKaraoke({ other: new Float32Array(4) })).toThrow(/vocals/);
  });

  it('mixes vocals back at a gain, and measures levels', () => {
    const inst: [Float32Array, Float32Array] = [new Float32Array([0.5, 0.5]), new Float32Array([0, 0])];
    const voc: [Float32Array, Float32Array] = [new Float32Array([0.2, -0.2]), new Float32Array([1, 1])];
    const m = mixWithVocals(inst, voc, 0.5);
    expect(m[0][0]).toBeCloseTo(0.6);
    expect(m[0][1]).toBeCloseTo(0.4);
    expect(m[1][0]).toBeCloseTo(0.5);
    expect(peak(m)).toBeCloseTo(0.6);
    expect(rms([new Float32Array([1, -1, 1, -1])])).toBeCloseTo(1);
  });

  it('computes SNR', () => {
    const ref = [new Float32Array([1, 1, 1, 1])];
    expect(snrDb(ref, ref)).toBe(Infinity);
    // error power = 0.01 per sample vs 1 → 20 dB
    expect(snrDb(ref, [new Float32Array([0.9, 1.1, 0.9, 1.1])])).toBeCloseTo(20, 5);
  });
});

describe('lrc', () => {
  const sample = `﻿[ti:Song]
[ar:Someone]
[offset:+250]
[00:12.00]First line
[00:05.5]Intro line
[00:20.123][01:02.00]Repeated <00:20.50>chorus
[00:30:50]Colon fraction
not a lyric line
[length: 03:00]`;

  it('parses stamps, metadata, offset, multi-stamps and word stamps', () => {
    const lrc = parseLrc(sample);
    expect(lrc.meta.ti).toBe('Song');
    expect(lrc.meta.ar).toBe('Someone');
    expect(lrc.offsetMs).toBe(250);
    expect(lrc.lines.map((l) => l.time)).toEqual([5.5, 12, 20.123, 30.5, 62]);
    expect(lrc.lines[2].text).toBe('Repeated chorus');
    expect(lrc.lines[4].text).toBe('Repeated chorus');
  });

  it('finds the active line by time', () => {
    const { lines } = parseLrc(sample);
    expect(activeLineIndex(lines, 0)).toBe(-1);
    expect(activeLineIndex(lines, 5.5)).toBe(0);
    expect(activeLineIndex(lines, 11.99)).toBe(0);
    expect(activeLineIndex(lines, 12)).toBe(1);
    expect(activeLineIndex(lines, 1000)).toBe(4);
    expect(activeLineIndex([], 3)).toBe(-1);
  });

  it('formats and round-trips', () => {
    expect(formatStamp(75.5)).toBe('01:15.50');
    expect(formatStamp(0)).toBe('00:00.00');
    expect(formatStamp(59.999)).toBe('01:00.00');
    const text = toLrc([{ time: 3.2, text: 'b' }, { time: 1, text: 'a' }], { ti: 'T', ar: '' });
    expect(text).toBe('[ti:T]\n[00:01.00]a\n[00:03.20]b\n');
    expect(parseLrc(text).lines).toEqual([{ time: 1, text: 'a' }, { time: 3.2, text: 'b' }]);
  });

  it('detects LRC and splits plain lyrics', () => {
    expect(looksLikeLrc(sample)).toBe(true);
    expect(looksLikeLrc('just words\nmore words')).toBe(false);
    expect(plainToLines('[Verse 1]\nHello\n\n  World  \n[Chorus]\nAgain')).toEqual(['Hello', 'World', 'Again']);
  });
});

describe('format', () => {
  it('formats bytes, clocks and durations', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(85034606)).toBe('85 MB');
    expect(formatBytes(6_700_000)).toBe('6.7 MB');
    expect(formatBytes(1.5e9)).toBe('1.50 GB');
    expect(formatClock(7)).toBe('0:07');
    expect(formatClock(205)).toBe('3:25');
    expect(formatClock(3723)).toBe('1:02:03');
    expect(formatDuration(42_000)).toBe('42 s');
    expect(formatDuration(185_000)).toBe('3 min 05 s');
    expect(formatDuration(3_720_000)).toBe('1 h 02 min');
  });

  it('estimates remaining time and real-time factor', () => {
    expect(estimateRemainingMs(10_000, 0.25)).toBeCloseTo(30_000);
    expect(estimateRemainingMs(10_000, 0)).toBeNull();
    expect(estimateRemainingMs(10_000, 1)).toBeNull();
    expect(realtimeFactor(30, 15_000)).toBeCloseTo(2);
    expect(realtimeFactor(30, 0)).toBe(0);
  });

  it('guesses a lyrics query from a file name', () => {
    expect(guessQueryFromFileName('01 - Artist - Song (Official Video).mp3')).toBe('Artist Song');
    expect(guessQueryFromFileName('my_song_name [Lyrics].m4a')).toBe('my song name');
    expect(guessQueryFromFileName('Plain.flac')).toBe('Plain');
    expect(baseName('a.b.mp3')).toBe('a.b');
    expect(baseName('.mp3')).toBe('song');
  });
});

describe('TapSync', () => {
  it('stamps lines in order, clamps backwards taps, supports undo', () => {
    const t = new TapSync(['one', 'two', 'three']);
    expect(t.nextText).toBe('one');
    t.tap(1.0);
    t.tap(0.5); // earlier than previous → clamped
    expect(t.lines()).toEqual([
      { time: 1, text: 'one' },
      { time: 1, text: 'two' },
    ]);
    expect(t.undo()).toBe(1);
    t.tap(2.5);
    t.tap(4);
    expect(t.done).toBe(true);
    expect(t.tap(9)).toBe(false);
    expect(t.nextText).toBeNull();
    expect(t.lines().map((l) => l.time)).toEqual([1, 2.5, 4]);
  });

  it('rejects empty lyrics', () => {
    expect(() => new TapSync([])).toThrow();
  });
});
