import { describe, expect, it } from 'vitest';
import { NOTE_STREAM_DEFAULTS, NoteStream, type AttackEvent, type NoteEvent, type NoteStreamFrame, type NoteStreamOptions } from '../../src/audio/note-stream';
import { OnsetDetector, type Onset } from '../../src/audio/onset';
import { midiToFreq, noteName } from '../../src/game/music';

const CHUNK = 128; // столько отсчётов за раз отдаёт AudioWorklet
interface Run { notes: NoteEvent[]; attacks: AttackEvent[]; frames: NoteStreamFrame[] }

/** Прогнать запись через NoteStream потоком. */
function run(x: Float32Array, sr: number, opts: Partial<NoteStreamOptions> = {}, chunk = CHUNK): Run {
  const ns = new NoteStream(sr, opts);
  const out: Run = { notes: [], attacks: [], frames: [] };
  const h = { onNote: (e: NoteEvent) => { out.notes.push(e); }, onAttack: (a: AttackEvent) => { out.attacks.push(a); }, onFrame: (f: NoteStreamFrame) => { out.frames.push(f); } };
  for (let i = 0; i < x.length; i += chunk) ns.push(x.subarray(i, Math.min(x.length, i + chunk)), h);
  return out;
}
/** Синтетическая «струна»: щипок в момент t0 — гармоники 1/n с затуханием и короткий щелчок. */
function pluck(out: Float32Array, sr: number, t0: number, hz: number, amp = 0.3, phase = 0): void {
  const i0 = Math.round(t0 * sr);
  let seed = (i0 * 2654435761) >>> 0;
  for (let i = i0; i < out.length; i++) {
    const t = (i - i0) / sr;
    let v = 0;
    for (let h = 1; h <= 8 && h * hz < 5000; h++) v += (amp / h) * Math.exp(-t * (1.5 + 0.8 * h)) * Math.sin(2 * Math.PI * h * hz * t + phase * h + h);
    seed = (seed * 1664525 + 1013904223) >>> 0;
    v += amp * 0.4 * (seed / 2 ** 32 - 0.5) * Math.exp(-t * 900);
    out[i] += v;
  }
}

function scale() {
  const sr = 48000;
  const notes = [43, 45, 47, 48, 50, 52, 54, 55].map((midi, i) => ({ midi, t: i + 0.15 }));
  const x = new Float32Array(sr * notes.length);
  for (const n of notes) pluck(x.subarray(0, Math.round(sr * (n.t + 0.85))), sr, n.t, midiToFreq(n.midi));
  return { x, sr, notes };
}

describe('OnsetDetector — атака', () => {
  const sr = 48000;
  const onsets = (x: Float32Array, chunk = CHUNK) => {
    const d = new OnsetDetector(sr);
    const out: Onset[] = [];
    for (let i = 0; i < x.length; i += chunk) d.process(x, i, Math.min(x.length, i + chunk), (o) => out.push(o));
    return out;
  };
  it('время атаки — с точностью до миллисекунды, а не до шага кадра', () => {
    const errs: number[] = [];
    for (const hz of [82.41, 110, 196, 329.63, 659.26]) {
      for (const t0 of [0.3, 0.30071, 0.3037, 0.3113]) { // нарочно не по сетке огибающей
        const x = new Float32Array(sr * 0.6);
        pluck(x, sr, t0, hz);
        const on = onsets(x);
        expect(on.length, `${hz} Гц`).toBe(1);
        expect(on[0].strong).toBe(true);
        errs.push((on[0].time - t0) * 1000);
      }
    }
    const worst = Math.max(...errs.map(Math.abs));
    expect(worst).toBeLessThan(1.5);
  });
  it('ровный звук и тишина атак не дают; куски любой длины дают одно и то же', () => {
    const x = new Float32Array(sr * 2);
    pluck(x, sr, 0.2, 82.41); // нижняя ми звенит 1,8 с: её собственные толчки раз в 12 мс — не атаки
    const a = onsets(x);
    expect(a.length).toBe(1);
    expect(onsets(new Float32Array(sr)).length).toBe(0);
    pluck(x, sr, 1.1, 146.83);
    expect(onsets(x, 1000)).toEqual(onsets(x, 128));
    expect(onsets(x, x.length)).toEqual(onsets(x, 128));
    expect(onsets(x).length).toBe(2);
  });
});

describe('NoteStream — контракт', () => {
  it('куски любой длины дают одни и те же события; поля события согласованы', () => {
    const { x, sr } = scale();
    const part = x.subarray(0, sr * 8);
    const a = run(part, sr, {}, 128), b = run(part, sr, {}, 1000), c = run(part, sr, {}, part.length);
    expect(a.notes.length).toBeGreaterThanOrEqual(7);
    expect(b.notes).toEqual(a.notes);
    expect(c.notes).toEqual(a.notes);
    expect(b.attacks).toEqual(a.attacks);
    expect(b.frames).toEqual(a.frames);
    for (const e of a.notes) {
      expect(e.name).toBe(noteName(e.midi));
      expect(e.confirmedAt).toBeGreaterThan(e.time);
      expect(e.confidence).toBeGreaterThan(0);
      expect(e.confidence).toBeLessThanOrEqual(1);
      expect(Math.abs(1200 * Math.log2(e.hz / midiToFreq(e.midi)) - e.cents)).toBeLessThan(1e-6);
      expect(Math.abs(e.cents)).toBeLessThanOrEqual(50);
      expect(e.rms).toBeGreaterThan(0.001);
      // решение принимается на границе шага в 128 отсчётов
      expect((Math.round(e.confirmedAt * sr)) % 128).toBe(0);
    }
    // на каждую ноту — принятая атака с тем же временем
    for (const e of a.notes.filter((n) => !n.soft)) expect(a.attacks.some((k) => k.accepted && k.time === e.time && k.midi === e.midi)).toBe(true);
  });
  it('кадры для графика: ~90 в секунду, нота держится, пока звучит', () => {
    const { x, sr, notes } = scale();
    const { frames } = run(x, sr);
    const perSec = frames.length / (x.length / sr);
    expect(perSec).toBeGreaterThan(80);
    expect(perSec).toBeLessThan(100);
    for (const f of frames) { expect(f.rms).toBeGreaterThanOrEqual(0); expect(f.threshold).toBeGreaterThan(0); expect(f.onsetEnv).toBeGreaterThanOrEqual(0); }
    // в кадре с атакой огибающая выше порога, между нотами — ниже
    const crossings = frames.filter((f) => f.onsetEnv > f.threshold).length;
    expect(crossings).toBeGreaterThanOrEqual(notes.length);
    expect(crossings).toBeLessThan(notes.length * 3);
    // пока нота звучит (t+0,1 … t+0,8), кадры показывают её
    let ok = 0, all = 0;
    for (const n of notes) for (const f of frames) if (f.time > n.t + 0.1 && f.time < n.t + 0.8) { all++; if (f.midi === n.midi) ok++; }
    expect(ok / all).toBeGreaterThan(0.95);
    // шумовой порог: открыт на нотах, закрыт в тишине до первой ноты
    expect(frames.filter((f) => f.time < notes[0].t - 0.05).every((f) => !f.gate)).toBe(true);
    expect(frames.filter((f) => f.time > notes[3].t + 0.1 && f.time < notes[3].t + 0.5).every((f) => f.gate)).toBe(true);
  });
  it('reset() и samplesSeen', () => {
    const { x, sr } = scale();
    const ns = new NoteStream(sr);
    const got: number[] = [];
    ns.push(x.subarray(0, sr * 2), { onNote: (e) => got.push(e.midi) });
    expect(ns.samplesSeen).toBe(sr * 2);
    expect(got).toEqual([43, 45]);
    ns.reset();
    expect(ns.samplesSeen).toBe(0);
    got.length = 0;
    ns.push(x.subarray(0, sr * 2), { onNote: (e) => got.push(e.midi) });
    expect(got).toEqual([43, 45]);
    expect(ns.opts.riseDb).toBe(NOTE_STREAM_DEFAULTS.riseDb);
  });
});

describe('NoteStream — что считается нотой', () => {
  const sr = 48000;
  it('ноты E2…E5 из тишины: правильная нота, время атаки в пределах 2 мс', () => {
    for (const midi of [40, 43, 45, 50, 55, 59, 64, 69, 76]) {
      const x = new Float32Array(sr * 0.7);
      pluck(x, sr, 0.25, midiToFreq(midi));
      const r = run(x, sr);
      expect(r.notes.map((e) => e.midi), noteName(midi)).toEqual([midi]);
      expect(Math.abs(r.notes[0].time - 0.25) * 1000, noteName(midi)).toBeLessThan(2);
      expect(Math.abs(r.notes[0].cents), noteName(midi)).toBeLessThan(15);
    }
  });
  it('переигрывание той же ноты — два события; щелчок поверх звенящей ноты — не событие', () => {
    const hz = midiToFreq(50);
    // 1) струну заглушили и дёрнули снова
    const x = new Float32Array(sr * 1.6);
    pluck(x, sr, 0.2, hz);
    const cut = Math.round(0.795 * sr);
    for (let i = cut; i < x.length; i++) x[i] *= Math.exp(-(i - cut) / (0.002 * sr)); // палец лёг на струну
    pluck(x, sr, 0.8, hz, 0.3, 1.9);
    const a = run(x, sr);
    expect(a.notes.map((e) => e.midi)).toEqual([50, 50]);
    expect(Math.abs(a.notes[1].time - 0.8) * 1000).toBeLessThan(2);
    // 2) струна звенит, по корпусу щёлкнули (всплеск шума, сама нота не тронута)
    const y = new Float32Array(sr * 1.6);
    pluck(y, sr, 0.2, hz);
    let seed = 11;
    for (let i = 0; i < 0.02 * sr; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; y[Math.round(0.8 * sr) + i] += 0.2 * (seed / 2 ** 32 - 0.5) * Math.exp(-i / (0.003 * sr)); }
    const b = run(y, sr);
    expect(b.notes.map((e) => e.midi)).toEqual([50]);
  });
  it('стук по корпусу (затухающий тон 110–200 Гц) — отклонён с причиной «стук»', () => {
    for (const f of [110, 150, 195]) {
      const x = new Float32Array(sr);
      let seed = 3;
      for (let i = 0; i < 0.12 * sr; i++) {
        const t = i / sr;
        seed = (seed * 1664525 + 1013904223) >>> 0;
        x[Math.round(0.3 * sr) + i] = 0.3 * (0.8 * Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 38) + 0.5 * (seed / 2 ** 31 - 1) * Math.exp(-t * 400));
      }
      const r = run(x, sr);
      expect(r.notes.length, `${f} Гц`).toBe(0);
      expect(r.attacks.map((a) => a.reason), `${f} Гц`).toEqual(['knock']);
    }
  });
  it('шум без периода (шипение, скрип) — не нота', () => {
    const x = new Float32Array(sr);
    let seed = 5;
    for (let i = 0; i < 0.2 * sr; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; x[Math.round(0.3 * sr) + i] = 0.2 * (seed / 2 ** 31 - 1) * Math.exp(-i / (0.08 * sr)); }
    const r = run(x, sr);
    expect(r.notes.length).toBe(0);
    expect(r.attacks.every((a) => !a.accepted)).toBe(true);
    expect(run(new Float32Array(sr), sr).attacks.length).toBe(0);
  });
});
