import { describe, expect, it } from 'vitest';
import { PitchTracker, detectPitch } from '../../src/audio/pitch';
import { freqToMidi, midiToFreq, noteName } from '../../src/game/music';

const CHUNK = 128; // столько отсчётов за раз отдаёт AudioWorklet
/** Синтетическая «струна»: основной тон и гармоники с убыванием 1/n. */
function tone(hz: number, sr: number, n: number, harmonics = 6, skipFundamental = false): Float32Array {
  const out = new Float32Array(n);
  for (let h = skipFundamental ? 2 : 1; h <= harmonics; h++) {
    if (h * hz > sr * 0.45) break;
    for (let i = 0; i < n; i++) out[i] += (0.3 / h) * Math.sin((2 * Math.PI * h * hz * i) / sr + h);
  }
  return out;
}

describe('detectPitch — один кадр', () => {
  it('чистые тоны E2…E6 при 48 и 44,1 кГц: ошибка меньше 1 цента', () => {
    let worst = 0;
    for (const sr of [48000, 44100]) {
      const size = new PitchTracker(sr).frameSize;
      for (let midi = 40; midi <= 88; midi++) {
        for (const off of [-30, 0, 17]) {
          const hz = midiToFreq(midi) * Math.pow(2, off / 1200);
          const r = detectPitch(tone(hz, sr, size), sr);
          expect(r, `${noteName(midi)} ${off}`).not.toBeNull();
          const err = Math.abs(1200 * Math.log2(r!.hz / hz));
          worst = Math.max(worst, err);
          expect(r!.clarity).toBeGreaterThan(0.95);
        }
      }
    }
    expect(worst).toBeLessThan(1);
  });
  it('без основного тона (только гармоники 2–6) — та же нота, а не октава выше', () => {
    for (const midi of [40, 45, 50, 55]) {
      const hz = midiToFreq(midi);
      const r = detectPitch(tone(hz, 48000, 3072, 6, true), 48000);
      expect(Math.round(freqToMidi(r!.hz))).toBe(midi);
    }
  });
  it('тишина и белый шум — ответа нет', () => {
    expect(detectPitch(new Float32Array(3072), 48000)).toBeNull();
    let seed = 1;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
    let hits = 0;
    for (let k = 0; k < 50; k++) {
      const f = new Float32Array(3072);
      for (let i = 0; i < f.length; i++) f[i] = 0.2 * rnd();
      if (detectPitch(f, 48000)) hits++;
    }
    expect(hits).toBe(0);
  });
});
describe('PitchTracker — поток', () => {
  it('куски любой длины дают одно и то же; время кадра идёт ровно по шагу', () => {
    const sr = 48000;
    const x = tone(midiToFreq(40), sr, sr * 3);
    const part = x.subarray(0, sr * 3);
    const run = (chunk: number) => {
      const tr = new PitchTracker(sr);
      const out: [number, number | null, number | null][] = [];
      for (let i = 0; i < part.length; i += chunk) tr.push(part.subarray(i, Math.min(part.length, i + chunk)), (r, end) => out.push([end, r.midi, r.cents]));
      return { out, tr };
    };
    const a = run(128), b = run(1000), c = run(part.length);
    expect(b.out).toEqual(a.out);
    expect(c.out).toEqual(a.out);
    const hop = a.tr.hopSize;
    a.out.forEach(([end], i) => expect(end).toBe((i + 1) * hop));
    expect(a.tr.samplesSeen).toBe(part.length);
    expect(a.tr.framesAnalyzed).toBe(a.out.length);
    // шаг ~10–12 мс, окно ≥ 5 периодов нижней ми
    expect(hop / sr).toBeGreaterThan(0.009);
    expect(hop / sr).toBeLessThan(0.0125);
    expect(a.tr.frameSize / sr).toBeGreaterThanOrEqual(5 / 82.41);
  });
  it('read() и debug: показание и то, что тюнер «видел»', () => {
    const sr = 48000;
    const x = tone(midiToFreq(40), sr, sr * 3);
    const tr = new PitchTracker(sr);
    expect(tr.read()).toMatchObject({ hz: null, midi: null, name: null, cents: null, stable: false, string: null });
    tr.push(x.subarray(0, Math.round(sr * 1.5))); // полторы секунды: звучит шестая струна
    const r = tr.read();
    expect(r).toMatchObject({ midi: 40, name: 'E2', stable: true });
    expect(r.string).toMatchObject({ string: 6, label: 'E', midi: 40 });
    expect(Math.abs(r.cents!)).toBeLessThan(10);
    expect(r.hz!).toBeGreaterThan(81);
    expect(r.hz!).toBeLessThan(84);
    expect(r.clarity).toBeGreaterThan(0.9);
    expect(r.rms).toBeGreaterThan(0.01);
    const d = tr.debug;
    expect(d.sampleRate).toBe(sr);
    expect(d.frame).toBeInstanceOf(Float32Array);
    expect(d.frame.length).toBe(tr.frameSize);
    expect(d.nsdf).toBeInstanceOf(Float32Array);
    expect(d.nsdf.length).toBeGreaterThan(sr / 82.41);
    expect(sr / d.peakLag!).toBeGreaterThan(81);
    expect(sr / d.peakLag!).toBeLessThan(84);
    tr.reset();
    expect(tr.read().midi).toBeNull();
  });
  it('расстроенная на полтона вниз струна показывается соседней нотой, а не пропадает', () => {
    const sr = 48000;
    const tr = new PitchTracker(sr);
    tr.push(tone(midiToFreq(39) * Math.pow(2, 20 / 1200), sr, sr)); // D#2 +20 центов — ниже E2
    const r = tr.read();
    expect(r.midi).toBe(39);
    expect(r.cents!).toBeGreaterThan(18);
    expect(r.cents!).toBeLessThan(22);
    expect(r.string).toMatchObject({ string: 6, label: 'E' });
    expect(r.string!.cents).toBeLessThan(-75);
  });
});

/** Добавить к out гармоники ноты f0 (амплитуда 0,3 / номер) с огибающей env(t). */
function addPartials(out: Float32Array, sr: number, f0: number, harmonics: number[], env: (t: number) => number): void {
  for (const h of harmonics) {
    const w = (2 * Math.PI * h * f0) / sr;
    for (let i = 0; i < out.length; i++) out[i] += (0.3 / h) * env(i / sr) * Math.sin(w * i + h);
  }
}
/** Плавный переход 0 → 1 между t0 и t1 (без щелчка: трекер не должен увидеть «атаку»). */
const ramp = (t: number, t0: number, t1: number) => (t <= t0 ? 0 : t >= t1 ? 1 : (t - t0) / (t1 - t0));

describe('PitchTracker — защита от октавных ошибок', () => {
  const sr = 48000;
  /** Прогнать поток и вернуть ноты трекера по времени + ноты покадрового detectPitch на тех же кадрах. */
  function both(x: Float32Array) {
    const tr = new PitchTracker(sr);
    const rows: { t: number; tracker: number | null; raw: number | null }[] = [];
    for (let i = 0; i < x.length; i += CHUNK) {
      tr.push(x.subarray(i, i + CHUNK), (r, end) => {
        const raw = end >= tr.frameSize ? detectPitch(x.subarray(end - tr.frameSize, end), sr) : null;
        rows.push({ t: end / sr, tracker: r.midi, raw: raw ? Math.round(freqToMidi(raw.hz)) : null });
      });
    }
    return rows;
  }
  const during = (rows: ReturnType<typeof both>, t0: number, t1: number) => rows.filter((r) => r.t >= t0 && r.t <= t1);

  it('октава вверх: основной тон ослаб, обертон почти равен ноте — трекер остаётся на ноте', () => {
    // 0–1 с: A2 со всеми гармониками. 1–1,3 с: нечётные гармоники (и основной тон) плавно слабеют в 10 раз —
    // чётные теперь дают пик NSDF на половине периода высотой ~0,93 от главного. 2,5–2,8 с: нечётные исчезают
    // совсем — теперь это честная A3, и трекер должен на неё перейти.
    const x = new Float32Array(sr * 4);
    addPartials(x, sr, 110, [2, 4, 6], () => 1);
    addPartials(x, sr, 110, [1, 3, 5], (t) => 1 - 0.897 * ramp(t, 1, 1.3) - 0.103 * ramp(t, 2.5, 2.8));
    const rows = both(x);
    expect(during(rows, 0.3, 1).every((r) => r.tracker === 45 && r.raw === 45)).toBe(true);
    const weak = during(rows, 1.45, 2.5);
    expect(weak.filter((r) => r.raw === 57).length / weak.length).toBeGreaterThan(0.9); // «в лоб» — октава вверх
    expect(weak.every((r) => r.tracker === 45)).toBe(true);                              // трекер держит A2
    expect(during(rows, 3.1, 4).every((r) => r.tracker === 57)).toBe(true);              // настоящая A3 принята
  });

  it('октава вниз: под нотой тихо звенит струна октавой ниже — трекер остаётся на ноте', () => {
    // 0–1 с: A3. 1–1,3 с: плавно появляется призвук A2 (только нечётные гармоники, в 3 раза тише):
    // общий период звука теперь вдвое длиннее, пик NSDF на периоде A3 падает до ~0,8 от главного.
    // 2,5–2,8 с: нижняя нота становится громче верхней — теперь главная она, и трекер должен перейти.
    const x = new Float32Array(sr * 4);
    addPartials(x, sr, 220, [1, 2, 3, 4, 5, 6], () => 1);
    addPartials(x, sr, 110, [1, 3, 5], (t) => 0.38 * ramp(t, 1, 1.3) + 1.6 * ramp(t, 2.5, 2.8));
    const rows = both(x);
    expect(during(rows, 0.3, 1).every((r) => r.tracker === 57 && r.raw === 57)).toBe(true);
    const ring = during(rows, 1.45, 2.5);
    expect(ring.filter((r) => r.raw === 45).length / ring.length).toBeGreaterThan(0.9); // «в лоб» — октава вниз
    expect(ring.every((r) => r.tracker === 57)).toBe(true);                             // трекер держит A3
    expect(during(rows, 3.1, 4).every((r) => r.tracker === 45)).toBe(true);             // громкая нижняя нота принята
  });

  it('нота на границе двух полутонов не мигает между ними', () => {
    // 48 центов выше A2 с медленным вибрато ±6 центов: частота гуляет через границу A2 / A#2
    const x = new Float32Array(sr * 3);
    let ph = 0;
    for (let i = 0; i < x.length; i++) {
      const cents = 48 + 6 * Math.sin((2 * Math.PI * 1.5 * i) / sr);
      ph += (2 * Math.PI * 110 * Math.pow(2, cents / 1200)) / sr;
      x[i] = 0.3 * Math.sin(ph) + 0.15 * Math.sin(2 * ph) + 0.1 * Math.sin(3 * ph);
    }
    const notes = new Set(during(both(x), 0.3, 3).map((r) => r.tracker));
    expect(notes.size).toBe(1);
  });
});
