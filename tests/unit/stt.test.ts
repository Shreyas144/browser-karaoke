import { describe, expect, it } from 'vitest';
import {
  STT_LANGUAGES,
  STT_MODELS,
  VOICE_LEVEL,
  WINDOW_S,
  expectedDownloadBytes,
  findVoice,
  isDegenerate,
  isNoise,
  isSttLanguage,
  isSttModel,
  progressFraction,
  rmsRange,
  sttDtype,
  tidyLines,
  windowLines,
} from '../../src/lib/stt';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/lib/settings';

const RATE = 1000; // tiny "sample rate" keeps the arrays small

/** Silence with a loud stretch from `from` to `to` seconds. */
function tone(seconds: number, from: number, to: number, level = 0.1): [Float32Array, Float32Array] {
  const l = new Float32Array(seconds * RATE);
  const r = new Float32Array(seconds * RATE);
  for (let i = from * RATE; i < to * RATE; i++) {
    l[i] = level;
    r[i] = level;
  }
  return [l, r];
}

describe('silence scan', () => {
  it('measures the level of a stretch', () => {
    const [l, r] = tone(2, 0, 2, 0.5);
    expect(rmsRange(l, r, 0, 1000)).toBeCloseTo(0.5, 5);
    expect(rmsRange(l, r, 1500, 1500)).toBe(0);
    expect(rmsRange(l, r, 5000, 6000)).toBe(0); // past the end
  });

  it('finds where singing starts, and nothing in silence', () => {
    const [l, r] = tone(20, 7, 12);
    const t = findVoice(l, r, RATE, 0);
    expect(t).not.toBeNull();
    expect(t as number).toBeGreaterThan(6.4);
    expect(t as number).toBeLessThanOrEqual(7);
    expect(findVoice(l, r, RATE, 12.6)).toBeNull();
    expect(findVoice(...tone(5, 0, 0), RATE, 0)).toBeNull();
  });

  it('ignores residue under the voice level', () => {
    const [l, r] = tone(5, 0, 5, VOICE_LEVEL / 2);
    expect(findVoice(l, r, RATE, 0)).toBeNull();
  });
});

describe('one window of phrases', () => {
  it('turns phrases into lines relative to the song', () => {
    const w = windowLines(
      [
        { text: ' first line ', timestamp: [0.5, 3] },
        { text: 'second', timestamp: [3.2, 9.9] },
      ],
      60,
      WINDOW_S,
    );
    expect(w.lines).toEqual([
      { time: 60.5, text: 'first line' },
      { time: 63.2, text: 'second' },
    ]);
    expect(w.advance).toBe(WINDOW_S);
  });

  it('drops a phrase cut off at the edge and restarts the next window there', () => {
    const w = windowLines(
      [
        { text: 'done', timestamp: [1, 5] },
        { text: 'cut off', timestamp: [26.4, null] },
      ],
      100,
      WINDOW_S,
    );
    expect(w.lines.map((x) => x.text)).toEqual(['done']);
    expect(w.advance).toBeCloseTo(26.4, 5);
  });

  it('always moves forward, even for an empty or odd window', () => {
    expect(windowLines([], 0, WINDOW_S).advance).toBe(WINDOW_S);
    expect(windowLines([{ text: 'x', timestamp: [0.2, null] }], 0, WINDOW_S).advance).toBe(WINDOW_S); // too early to restart there
    expect(windowLines([{ text: 'x', timestamp: [0, null] }], 0, 12).advance).toBe(12); // short last window: take it all
    expect(windowLines([], 0, 0.2).advance).toBe(1);
  });

  it('skips empty text', () => {
    expect(windowLines([{ text: '   ', timestamp: [0, 2] }], 0, WINDOW_S).lines).toEqual([]);
  });
});

describe('loops', () => {
  it('spots text that is stuck on a few characters', () => {
    expect(isDegenerate('త్ుుుుుుుు '.repeat(40))).toBe(true);
    expect(isDegenerate('ఎ ' + 'ఎ '.repeat(60))).toBe(true);
    expect(isDegenerate('la'.repeat(30))).toBe(true);
    expect(isDegenerate('x'.repeat(10))).toBe(true);
    expect(isDegenerate('word '.repeat(10))).toBe(true);
    expect(isDegenerate('a'.repeat(5) + ' b'.repeat(500))).toBe(true); // far too long for one line
  });

  it('lets real lines through, repeats of a short chorus included', () => {
    expect(isDegenerate('This is a test of the browser karaoke maker.')).toBe(false);
    expect(isDegenerate('I love you, I love you, I love you')).toBe(false);
    expect(isDegenerate('oh oh oh')).toBe(false);
    expect(isDegenerate('')).toBe(false);
    expect(isDegenerate('ഒരു കൊച്ചു സ്വപ്നം കണ്ടു ഞാൻ ഇന്നലെ രാത്രിയിൽ')).toBe(false);
  });
});

describe('clean-up', () => {
  it('recognises noise', () => {
    for (const t of ['', '  ', '[Music]', '(applause)', '♪♪', '♫ ♫', '...', 'Thank you.', 'Thanks for watching!', 'Subtitles by the Amara.org community']) {
      expect(isNoise(t), t).toBe(true);
    }
    for (const t of ['I love you', 'Thank you for the music', 'oh oh oh']) expect(isNoise(t), t).toBe(false);
  });

  it('removes noise, strips note symbols and sorts', () => {
    const out = tidyLines([
      { time: 9, text: 'later line' },
      { time: 1, text: '♪ first line ♪' },
      { time: 4, text: '[Music]' },
    ]);
    expect(out).toEqual([
      { time: 1, text: 'first line' },
      { time: 9, text: 'later line' },
    ]);
  });

  it('keeps a repeated chorus line a few times but cuts a Whisper loop', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ time: i, text: 'la la la' }));
    expect(tidyLines(rows(3))).toHaveLength(3);
    expect(tidyLines(rows(40))).toHaveLength(4);
    const mixed = [...rows(10), { time: 20, text: 'verse' }, ...rows(2).map((l) => ({ ...l, time: l.time + 30 }))];
    expect(tidyLines(mixed).map((l) => l.text)).toEqual(['la la la', 'la la la', 'la la la', 'la la la', 'verse', 'la la la', 'la la la']);
  });

  it('turns progress into a fraction', () => {
    expect(progressFraction(30, 120)).toBe(0.25);
    expect(progressFraction(500, 120)).toBe(1);
    expect(progressFraction(5, 0)).toBe(0);
  });
});

describe('catalogue', () => {
  it('knows its models and languages', () => {
    expect(STT_MODELS.map((m) => m.id)).toEqual(['base', 'small', 'turbo']);
    expect(isSttModel('small')).toBe(true);
    expect(isSttModel('large')).toBe(false);
    expect(isSttLanguage('ml')).toBe(true);
    expect(isSttLanguage('auto')).toBe(true);
    expect(isSttLanguage('klingon')).toBe(false);
    expect(new Set(STT_LANGUAGES.map((l) => l.code)).size).toBe(STT_LANGUAGES.length);
  });

  it('knows how much a first download fetches', () => {
    expect(expectedDownloadBytes('base', 'f16')).toBe(169_000_000);
    expect(expectedDownloadBytes('small', 'cpu')).toBe(254_000_000);
    expect(expectedDownloadBytes('turbo', 'f32')).toBe(763_000_000);
  });

  it('picks the files to fetch for each kind of machine', () => {
    expect(sttDtype('small', 'f16')).toEqual({ encoder_model: 'fp16', decoder_model_merged: 'q4' });
    expect(sttDtype('small', 'f32')).toEqual({ encoder_model: 'fp32', decoder_model_merged: 'q4' });
    expect(sttDtype('turbo', 'f16')).toEqual({ encoder_model: 'q4f16', decoder_model_merged: 'q4f16' });
    expect(sttDtype('turbo', 'f32')).toEqual({ encoder_model: 'q4', decoder_model_merged: 'q4' });
    expect(sttDtype('base', 'cpu')).toEqual({ encoder_model: 'q8', decoder_model_merged: 'q8' });
  });

  it('is part of the saved settings', () => {
    expect(DEFAULT_SETTINGS.sttModel).toBe('small');
    expect(DEFAULT_SETTINGS.sttLang).toBe('auto');
    const s = sanitizeSettings({ sttModel: 'turbo', sttLang: 'ml' }, () => true);
    expect(s).toMatchObject({ sttModel: 'turbo', sttLang: 'ml' });
    expect(sanitizeSettings({ sttModel: 'huge', sttLang: 'xx' }, () => true)).toMatchObject({ sttModel: 'small', sttLang: 'auto' });
  });
});
