import { describe, expect, it } from 'vitest';
import type { ChartEvent } from '../../src/game/chart';
import { HitJudge } from '../../src/game/judge';
import { ScoreKeeper, multiplierFor } from '../../src/game/score';
import { CalibrationSession, estimateOffset, estimateVideoOffset, metronomeBeats } from '../../src/game/calibration';

describe('HitJudge — правила', () => {
  const ev = (t: number, midi: number): ChartEvent => ({ t, dur: 0.25, notes: [{ string: 1, fret: 0, midi }] });
  const cfg = { hitWindowMs: 100, pitchToleranceCents: 50, perfectWindowMs: 35 };
  const note = (time: number, midi: number, cents = 0) => ({ time, midi, cents, confidence: 0.9 });

  it('окно ±100 мс и ±50 центов: perfect, good, мимо', () => {
    const j = new HitJudge([ev(1, 52), ev(2, 52), ev(3, 52), ev(4, 52), ev(5, 52)], cfg);
    expect(j.onNote(note(1.02, 52))).toMatchObject({ index: 0, grade: 'perfect', hit: true });
    const good = j.onNote(note(2.08, 52, -30))!;
    expect(good).toMatchObject({ index: 1, grade: 'good', hit: true, why: 'поздно на 80 мс' });
    expect(good.deltaMs).toBeCloseTo(80, 6);
    expect(good.cents).toBeCloseTo(-30, 6);
    expect(j.onNote(note(2.9, 52, 49))).toMatchObject({ index: 2, grade: 'good', why: 'рано на 100 мс' }); // ровно на краю окна
    expect(j.onNote(note(4.101, 52))).toBeNull();          // на 101 мс позже — мимо окна
    expect(j.onNote(note(5.0, 52, 51))).toBeNull();        // 51 цент — мимо по высоте (решение — в tick)
    const rest = j.tick(10);
    expect(rest.map((r) => [r.index, r.grade, r.why])).toEqual([[3, 'miss', 'поздно на 101 мс'], [4, 'wrong', 'не строит: E3 выше на 51 центов']]);
    expect(j.done).toBe(true);
  });

  it('промах объявляется не сразу: событие ноты приходит позже своей атаки', () => {
    const j = new HitJudge([ev(1, 52)], cfg, { settleMs: 150 });
    expect(j.tick(1.2)).toEqual([]);                        // окно кончилось на 1,1 — ждём ещё 150 мс
    expect(j.onNote(note(1.09, 52))).toMatchObject({ hit: true }); // нота с атакой на 1,09 дошла только сейчас
    expect(j.tick(2)).toEqual([]);
  });

  it('не та нота: окно не закрывает, а правильная после неё — попадание', () => {
    const j = new HitJudge([ev(1, 52), ev(2, 52)], cfg);
    expect(j.onNote(note(0.95, 50))).toBeNull();
    expect(j.onNote(note(1.03, 52))).toMatchObject({ index: 0, hit: true });
    expect(j.onNote(note(2.0, 51))).toBeNull();
    const [w] = j.tick(3);
    expect(w).toMatchObject({ index: 1, grade: 'wrong', hit: false, playedMidi: 51, why: 'не та нота: D#3 вместо E3' });
    expect(w.cents).toBeCloseTo(-100, 6);
  });

  it('wrongEndsNote: чужая нота закрывает ноту сразу', () => {
    const j = new HitJudge([ev(1, 52)], cfg, { wrongEndsNote: true });
    expect(j.onNote(note(0.98, 50))).toMatchObject({ grade: 'wrong', why: 'не та нота: D3 вместо E3' });
    expect(j.onNote(note(1.0, 52))).toBeNull();
  });

  it('две одинаковые ноты подряд: каждая атака — своей ноте, лишняя не считается', () => {
    const j = new HitJudge([ev(1, 45), ev(1.15, 45)], cfg);
    expect(j.onNote(note(1.06, 45))).toMatchObject({ index: 0 });   // ближе к первой
    expect(j.onNote(note(1.09, 45))).toMatchObject({ index: 1 });   // первая занята — вторая
    expect(j.onNote(note(1.12, 45))).toBeNull();                    // обе заняты — лишняя
    expect(j.strays).toBe(1);
  });

  it('октава — другая нота', () => {
    const j = new HitJudge([ev(1, 52)], cfg);
    expect(j.onNote(note(1, 40))).toBeNull();
    expect(j.onNote(note(1.01, 64))).toBeNull();
    expect(j.tick(5)[0]).toMatchObject({ grade: 'wrong', why: 'не та нота: E2 вместо E3' });
  });

  it('expected(): что ждём рядом с моментом — только ноты без решения, чьё окно его накрывает', () => {
    const j = new HitJudge([ev(1, 40), ev(1.15, 43), ev(2, 45)], cfg);
    // строго окно попадания (запас 0)
    expect(j.expected(0.5, 0)).toEqual([]);
    expect(j.expected(0.95, 0)).toEqual([40]);
    expect(j.expected(1.08, 0)).toEqual([40, 43]);
    expect(j.expected(1.9, 0)).toEqual([45]);
    expect(j.expected(2.11, 0)).toEqual([]);
    expect(j.expected(2.11, 20)).toEqual([45]);
    // по умолчанию — с запасом до ±nearMissMs (300 мс): чтобы промах можно было объяснить «рано/поздно на N мс»
    expect(j.expected(0.5)).toEqual([]);
    expect(j.expected(0.75)).toEqual([40]);
    expect(j.expected(1.75)).toEqual([45]);
    expect(j.expected(2.25)).toEqual([45]);
    expect(j.expected(2.35)).toEqual([]);
    j.onNote(note(1.0, 40));
    expect(j.expected(1.08, 0)).toEqual([43]);
  });

  it('числа берутся из конфига', () => {
    const tight = new HitJudge([ev(1, 52), ev(2, 52)], { hitWindowMs: 50, pitchToleranceCents: 10 });
    expect(tight.onNote(note(1.06, 52))).toBeNull();
    expect(tight.onNote(note(2.0, 52, 12))).toBeNull();
    expect(tight.finish(3).map((r) => r.grade)).toEqual(['miss', 'wrong']);
  });
});

describe('ScoreKeeper — очки и комбо', () => {
  const hit = (grade: 'perfect' | 'good', deltaMs = 0) => ({ grade, hit: true, deltaMs });
  const miss = { grade: 'miss' as const, hit: false, deltaMs: null };

  it('множитель: x1, с 10 подряд x2, с 20 x3, с 30 x4', () => {
    expect([0, 9, 10, 19, 20, 29, 30, 100].map((c) => multiplierFor(c))).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    const k = new ScoreKeeper();
    let total = 0;
    for (let i = 1; i <= 31; i++) {
      const r = k.apply(hit('perfect'));
      expect(r.multiplier).toBe(i >= 30 ? 4 : i >= 20 ? 3 : i >= 10 ? 2 : 1);
      expect(r.gained).toBe(100 * r.multiplier);
      total += r.gained;
    }
    expect(k.score).toBe(total);
    expect(k.combo).toBe(31);
    expect(k.multiplier).toBe(4);
  });

  it('промах и «не та нота» сбрасывают комбо, очков не дают', () => {
    const k = new ScoreKeeper();
    for (let i = 0; i < 12; i++) k.apply(hit('good', 40));
    expect(k.multiplier).toBe(2);
    expect(k.apply(miss)).toEqual({ gained: 0, multiplier: 1 });
    expect(k.combo).toBe(0);
    expect(k.maxCombo).toBe(12);
    k.apply({ grade: 'wrong', hit: false, deltaMs: 10 });
    k.apply(hit('perfect', -20));
    const st = k.stats();
    expect(st).toMatchObject({ judged: 15, hits: 13, perfect: 1, good: 12, misses: 1, wrong: 1, maxCombo: 12 });
    expect(st.accuracy).toBeCloseTo(13 / 15, 6);
    expect(st.meanMs).toBeCloseTo((12 * 40 - 20) / 13, 6);
    expect(st.meanAbsMs).toBeCloseTo((12 * 40 + 20) / 13, 6);
    expect(st.score).toBe(9 * 50 + 3 * 100 + 100);
  });
});

describe('калибровка — математика', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const gauss = () => { let s = 0; for (let i = 0; i < 6; i++) s += rnd(); return (s - 3) / Math.sqrt(0.5); };
  const beats = metronomeBeats(2, 100, 16);

  it('ровная игра со смещением: находит его', () => {
    for (const off of [-30, 0, 45, 120, 210]) {
      const r = estimateOffset(beats, beats.map((b) => b + off / 1000 + (gauss() * 8) / 1000));
      expect(r.ok).toBe(true);
      expect(r.used).toBe(16);
      expect(Math.abs(r.offsetMs - off)).toBeLessThan(6);
      expect(r.spreadMs).toBeLessThan(15);
    }
  });

  it('лишние удары и пропуски не мешают', () => {
    const on = beats.map((b) => b + 0.06 + (gauss() * 6) / 1000);
    on.splice(11, 1); on.splice(4, 1);                 // два пропуска
    on.push(beats[2] + 0.31, beats[7] - 0.2, beats[9] + 0.27, 0.5, 1.1); // лишние: между долями и во время отсчёта
    const r = estimateOffset(beats, on);
    expect(r.ok).toBe(true);
    expect(r.used).toBe(14);
    expect(r.total).toBe(16);
    expect(Math.abs(r.offsetMs - 60)).toBeLessThan(5);
    expect(r.perBeat.filter((p) => p.deltaMs === null).map((p) => p.beat)).toEqual([beats[4], beats[11]]);
  });

  it('один-два удара мимо (на 150 мс) — выбросы, ответ не сдвигается', () => {
    const on = beats.map((b) => b + 0.045 + (gauss() * 5) / 1000);
    on[3] += 0.15; on[10] -= 0.13;
    const r = estimateOffset(beats, on);
    expect(r.ok).toBe(true);
    expect(r.used).toBe(14);
    expect(Math.abs(r.offsetMs - 45)).toBeLessThan(4);
    expect(r.perBeat[3]).toMatchObject({ used: false });
  });

  it('играл не в такт — ok = false и понятно почему', () => {
    const sloppy = estimateOffset(beats, beats.map((b) => b + 0.04 + (rnd() - 0.5) * 0.36));
    expect(sloppy.ok).toBe(false);
    expect(sloppy.why).toMatch(/неровно|в такт только/);
    const few = estimateOffset(beats, beats.slice(0, 5).map((b) => b + 0.05));
    expect(few.ok).toBe(false);
    expect(few.why).toMatch(/мало ударов: 5 из 16/);
    const none = estimateOffset(beats, []);
    expect(none.ok).toBe(false);
    expect(none.used).toBe(0);
    expect(Number.isNaN(none.offsetMs)).toBe(true);
    const offbeat = estimateOffset(beats, beats.map((b) => b + 0.29));
    expect(offbeat.ok).toBe(false);
    expect(offbeat.why).toMatch(/между щелчками/);
  });

  it('minUsed: живое значение по первым ударам', () => {
    const r = estimateOffset(beats.slice(0, 4), beats.slice(0, 4).map((b) => b + 0.05), { minUsed: 3 });
    expect(r.ok).toBe(true);
    expect(r.offsetMs).toBeCloseTo(50, 3);
  });

  it('поправка картинки: та же математика на нажатиях пробела', () => {
    const flashes = metronomeBeats(1, 80, 12);
    const r = estimateVideoOffset(flashes, flashes.map((f) => f + 0.033 + (gauss() * 15) / 1000));
    expect(r.ok).toBe(true);
    expect(Math.abs(r.offsetMs - 33)).toBeLessThan(10);
    const bad = estimateVideoOffset(flashes, flashes.slice(0, 3));
    expect(bad.ok).toBe(false);
    expect(bad.why).toMatch(/мало нажатий/);
  });

  it('CalibrationSession: расписание щелчков, живое значение, итог', () => {
    const s = new CalibrationSession(10, { bpm: 100, count: 16, countIn: 4 });
    expect(s.countIn).toEqual(metronomeBeats(10, 100, 4));
    expect(s.beats.length).toBe(16);
    expect(s.beats[0]).toBeCloseTo(12.4, 6);
    expect(s.clicks.length).toBe(20);
    expect(s.push(10.6)).toBeNull();                    // удар во время отсчёта — не к доле
    expect(s.live(13)).toBeNull();
    for (let i = 0; i < 16; i++) {
      const p = s.push(s.beats[i] + 0.07)!;
      expect(p.beat).toBe(i);
      expect(p.deltaMs).toBeCloseTo(70, 3);
      if (i === 5) expect(s.live(s.beats[5] + 0.1)!.offsetMs).toBeCloseTo(70, 3);
    }
    const r = s.result();
    expect(r.ok).toBe(true);
    expect(r.offsetMs).toBeCloseTo(70, 3);
    expect(r.used).toBe(16);
  });
});
