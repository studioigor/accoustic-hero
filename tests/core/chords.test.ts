import { describe, expect, it } from 'vitest';
import { checkChord } from '../../src/audio/chord-check';
import type { ChartEvent, LevelName } from '../../src/game/chart';
import { chordNotes } from '../../src/game/chord-shapes';
import { chordNeed } from '../../src/game/chords';
import { DEFAULT_CONFIG } from '../../src/game/config';
import { HitJudge } from '../../src/game/judge';
import { midiToFreq, noteName } from '../../src/game/music';

const LEVELS: LevelName[] = ['easy', 'medium', 'hard'];
const midis = (name: string) => chordNotes(name).map((n) => n.midi);
const names = (m: readonly number[]) => m.map((x) => noteName(x)).join(', ');
/** Та же запись на другой частоте дискретизации (в браузере AudioContext обычно 48 кГц, а записи — 44,1). */
function resample(x: Float32Array, from: number, to: number): Float32Array {
  const out = new Float32Array(Math.floor((x.length - 1) * (to / from)));
  for (let i = 0; i < out.length; i++) { const p = (i * from) / to, k = Math.floor(p), f = p - k; out[i] = x[k] * (1 - f) + x[k + 1] * f; }
  return out;
}
describe('chordNeed — сколько нот из M надо найти', () => {
  it('таблица порогов', () => {
    const table: Record<string, Record<string, number>> = {};
    for (const level of LEVELS) { table[level] = {}; for (const m of [6, 5, 4, 3, 2]) table[level][`${m}`] = chordNeed(m, level); }
    expect(table.easy).toEqual({ 6: 3, 5: 3, 4: 2, 3: 2, 2: 2 });
    expect(table.medium).toEqual({ 6: 4, 5: 4, 4: 3, 3: 2, 2: 2 });
    expect(table.hard).toEqual({ 6: 5, 5: 5, 4: 4, 3: 3, 2: 2 });
  });
  it('строже уровень — не меньше нот; не больше, чем есть; по умолчанию medium', () => {
    for (let m = 1; m <= 6; m++) {
      expect(chordNeed(m, 'easy')).toBeLessThanOrEqual(chordNeed(m, 'medium'));
      expect(chordNeed(m, 'medium')).toBeLessThanOrEqual(chordNeed(m, 'hard'));
      expect(chordNeed(m, 'hard')).toBeLessThanOrEqual(m);
      expect(chordNeed(m)).toBe(chordNeed(m, 'medium'));
      if (m >= 2) expect(chordNeed(m, 'easy')).toBeGreaterThanOrEqual(2);
    }
    expect(chordNeed(1, 'hard')).toBe(1);
    expect(DEFAULT_CONFIG.chordLevel).toBe('medium');
  });
});

describe('checkChord — на придуманном звуке (струны с обертонами)', () => {
  const SR = 44100;
  /** Струны: у каждой ноты шесть обертонов, затухание, свои фазы. 140 мс. */
  const strings = (notes: number[], dur = 0.14, gain = 0.1): Float32Array => {
    const x = new Float32Array(Math.round(dur * SR));
    notes.forEach((m, s) => {
      const f0 = midiToFreq(m);
      for (let h = 1; h <= 6; h++) {
        const a = gain / h, ph = 1.7 * s + 0.9 * h, w = 2 * Math.PI * f0 * h * 1.0002 ** s;
        for (let i = 0; i < x.length; i++) x[i] += a * Math.exp(-(1.5 + 0.4 * h) * (i / SR)) * Math.sin((w * i) / SR + ph);
      }
    });
    return x;
  };
  const found = (sound: number[], expected: number[]) => checkChord(strings(sound), SR, expected).found.length;

  it('свой аккорд: находятся все ноты (E, Am, D, G5)', () => {
    for (const c of ['E', 'Am', 'D', 'G5']) {
      const r = checkChord(strings(midis(c)), SR, midis(c));
      expect(r.missing, `${c}: нет ${names(r.missing)}`).toEqual([]);
      expect(r.score).toBe(1);
      for (const n of r.notes) expect(n.score).toBeGreaterThan(0.5);
    }
  });
  it('чужой аккорд: общих нот мало — и найдено мало', () => {
    expect(found(midis('E'), midis('D'))).toBe(0);
    expect(found(midis('C'), midis('E'))).toBeLessThanOrEqual(2); // общие: ми малой и ми первой октавы
    expect(found(midis('G'), midis('D'))).toBeLessThanOrEqual(1); // общая: ре малой
    expect(found(midis('G5'), midis('C5'))).toBeLessThanOrEqual(1); // общая: соль малой
    expect(found(midis('F5'), midis('C5'))).toBeLessThanOrEqual(1); // общая: до малой
  });
  it('соседний полутон — не та нота: F вместо E, G# вместо A', () => {
    const E = midis('E');
    expect(found(E.map((m) => m + 1), E)).toBe(0);
    expect(found(midis('A').map((m) => m - 1), midis('A'))).toBe(0);
  });
  it('одна басовая струна — не аккорд: её обертоны (ми всех октав и си) в зачёт не идут', () => {
    const r = checkChord(strings([40]), SR, midis('E'));
    expect(r.found.length).toBeLessThanOrEqual(1);
    const p = checkChord(strings([40]), SR, midis('E5'));
    expect(p.found.length).toBeLessThanOrEqual(1);
  });
  it('нота октавой ниже ожидаемой — «чужая»: E2 вместо E3 + B3 не даёт ми малой', () => {
    const r = checkChord(strings([40, 47]), SR, [52, 59]);
    expect(r.found).not.toContain(52);
  });
  it('тишина и шум — ничего', () => {
    expect(checkChord(new Float32Array(6000), SR, midis('E')).found).toEqual([]);
    let seed = 12345;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
    const noise = new Float32Array(6174);
    for (let i = 0; i < noise.length; i++) noise[i] = 0.02 * rnd();
    for (const c of ['E', 'G', 'C', 'A5']) expect(checkChord(noise, SR, midis(c)).found.length, c).toBeLessThan(chordNeed(midis(c).length, 'easy'));
  });
  it('та же проверка на 48 кГц', () => {
    const x = resample(strings(midis('G'), 0.16), SR, 48000);
    expect(checkChord(x, 48000, midis('G')).missing).toEqual([]);
    expect(checkChord(x, 48000, midis('D')).found.length).toBeLessThanOrEqual(1);
  });
});

describe('HitJudge — аккорды: правила', () => {
  const G = midis('G'), C = midis('C'), E5 = midis('E5');
  const cfg = { ...DEFAULT_CONFIG };
  const ev = (t: number, name: string): ChartEvent => ({ t, dur: 0.3, notes: chordNotes(name), name, dir: 'down' });
  const hit = (j: HitJudge, t: number, expected: number[], found: number[]) => j.onChord({ time: t, expected, found });

  it('удар в окне и нот хватает — попадание; в Judgment.chord — сколько надо, из скольких, что нашлось', () => {
    const j = new HitJudge([ev(2, 'G')], cfg);
    const res = hit(j, 2.02, G, G.slice(0, 4))!;
    expect(res.hit).toBe(true);
    expect(res.grade).toBe('perfect');
    expect(res.deltaMs).toBeCloseTo(20, 6);
    expect(res.chord).toEqual({ need: 4, of: 6, found: G.slice(0, 4), missing: G.slice(4) });
    const late = new HitJudge([ev(2, 'G')], cfg);
    const g = hit(late, 2.08, G, G)!;
    expect(g.grade).toBe('good');
    expect(g.why).toBe('поздно на 80 мс');
  });
  it('нот не хватило — «не тот аккорд» простыми словами: нашёл 2 из 6: нет …', () => {
    const j = new HitJudge([ev(2, 'G')], cfg);
    expect(hit(j, 2.0, G, [G[0], G[5]])).toBeNull();
    const out = j.tick(2.4);
    expect(out.length).toBe(1);
    expect(out[0].grade).toBe('wrong');
    expect(out[0].hit).toBe(false);
    expect(out[0].why).toBe('нашёл 2 из 6: нет B2, D3, G3, B3');
    expect(out[0].chord).toEqual({ need: 4, of: 6, found: [G[0], G[5]], missing: G.slice(1, 5) });
  });
  it('порог зависит от уровня: 4 из 6 — попадание на easy и medium, на hard нет; 3 из 6 — только на easy', () => {
    for (const [k, want] of [[4, { easy: true, medium: true, hard: false }], [3, { easy: true, medium: false, hard: false }], [5, { easy: true, medium: true, hard: true }], [2, { easy: false, medium: false, hard: false }]] as const) {
      for (const level of LEVELS) {
        const j = new HitJudge([ev(2, 'G')], { ...cfg, chordLevel: level });
        expect(!!hit(j, 2, G, G.slice(0, k))?.hit, `${k} из 6 на ${level}`).toBe(want[level]);
      }
    }
    // уровень можно менять на ходу
    const j = new HitJudge([ev(2, 'G'), ev(3, 'G')], cfg);
    j.chordLevel = 'hard';
    expect(hit(j, 2, G, G.slice(0, 4))).toBeNull();
    j.chordLevel = 'easy';
    expect(hit(j, 3, G, G.slice(0, 3))?.hit).toBe(true);
  });
  it('пауэр-корд из трёх нот: 2 из 3 на easy и medium, 3 из 3 на hard', () => {
    for (const level of LEVELS) {
      const j = new HitJudge([ev(2, 'E5')], { ...cfg, chordLevel: level });
      expect(!!hit(j, 2, E5, E5.slice(0, 2))?.hit).toBe(level !== 'hard');
    }
  });
  it('одна нота из аккорда — не попадание: ни через onNote, ни как «нашёл 1 из 6»', () => {
    const j = new HitJudge([ev(2, 'G')], cfg);
    expect(j.onNote({ time: 2.0, midi: G[3], cents: 0, confidence: 1 })).toBeNull();
    expect(j.strays).toBe(0); // нота внутри удара по аккорду — не «лишняя»
    expect(hit(j, 2.0, G, [G[3]])).toBeNull();
    const out = j.tick(2.4);
    expect(out[0].grade).toBe('wrong');
    expect(out[0].why).toBe('нашёл 1 из 6: нет G2, B2, D3, B3, G4');
    for (const level of LEVELS) {
      const k = new HitJudge([ev(2, 'E5')], { ...cfg, chordLevel: level });
      expect(hit(k, 2, E5, [E5[0]])).toBeNull();
    }
  });
  it('удара не было — промах «не сыгран»; решение не раньше, чем успеет прийти ответ проверки (230 мс после окна)', () => {
    const j = new HitJudge([ev(2, 'G')], cfg);
    expect(j.tick(2.25)).toEqual([]); // для одиночной ноты окно уже закрылось бы, аккорд ещё ждёт
    expect(j.tick(2.32)).toEqual([]);
    const out = j.tick(2.34);
    expect(out[0].grade).toBe('miss');
    expect(out[0].why).toBe('не сыгран');
    expect(out[0].chord).toBeUndefined();
  });
  it('верный аккорд мимо окна — промах «поздно на 170 мс»', () => {
    const j = new HitJudge([ev(2, 'G')], cfg);
    expect(hit(j, 2.17, G, G)).toBeNull();
    const out = j.tick(2.6);
    expect(out[0].grade).toBe('miss');
    expect(out[0].why).toBe('поздно на 170 мс');
    expect(out[0].deltaMs).toBeCloseTo(170, 6);
  });
  it('удар рядом с аккордом, а ответ проверки ещё в пути — промах не объявляется, пока ответ не пришёл', () => {
    const j = new HitJudge([ev(2, 'G')], cfg);
    expect(j.expectedChords(2.18)).toEqual([G]); // поток услышал удар на 2,18 и спросил, что игра ждёт
    expect(j.tick(2.34)).toEqual([]);            // окно аккорда прошло, но ответ по удару ещё не пришёл
    expect(hit(j, 2.18, G, G)).toBeNull();       // ответ: аккорд верный, но мимо окна
    expect(j.tick(2.36)[0].why).toBe('поздно на 180 мс');
    // ответ так и не пришёл — ждём не дольше chordSettleMs после удара
    const k = new HitJudge([ev(2, 'G')], cfg);
    k.expectedChords(2.18);
    expect(k.tick(2.40)).toEqual([]);
    expect(k.tick(2.42)[0].why).toBe('не сыгран');
  });
  it('каждый удар — отдельная атака: три удара одним аккордом через 333 мс — три попадания, по одному на удар', () => {
    const j = new HitJudge([ev(2, 'G'), ev(2.333, 'G'), ev(2.667, 'G')], cfg);
    expect(hit(j, 2.01, G, G)!.index).toBe(0);
    expect(hit(j, 2.01, G, G)).toBeNull(); // тот же удар второй раз не считается
    expect(hit(j, 2.34, G, G)!.index).toBe(1);
    expect(hit(j, 2.68, G, G)!.index).toBe(2);
    expect(j.done).toBe(true);
  });
  it('удар на стыке двух разных аккордов: проверка приходит по каждому кандидату, засчитывается один', () => {
    const j = new HitJudge([ev(2, 'G'), ev(2.15, 'C')], cfg);
    expect(j.expectedChords(2.07)).toEqual([G, C]);
    // звучит C: по G найдена одна общая нота, по C — все
    expect(hit(j, 2.07, G, [G[3]])).toBeNull();
    const res = hit(j, 2.07, C, C)!;
    expect(res.index).toBe(1);
    expect(res.hit).toBe(true);
    expect(j.tick(2.5)[0].grade).toBe('wrong');
  });
  it('expectedChords: одинаковые аккорды подряд — один кандидат, ближайший первым; expected() аккорды не называет', () => {
    const j = new HitJudge([ev(2, 'G'), ev(2.333, 'G'), ev(2.5, 'C'), { t: 2.6, dur: 0.3, notes: [{ string: 1, fret: 0, midi: 64 }] }], cfg);
    expect(j.expectedChords(2.3)).toEqual([G, C]);
    expect(j.expectedChords(2.45)).toEqual([C, G]);
    expect(j.expectedChords(1.0)).toEqual([]);
    expect(j.expected(2.5)).toEqual([64]);
  });
  it('направление удара не проверяется: вверх и вниз судятся одинаково', () => {
    const up: ChartEvent = { ...ev(2, 'G'), dir: 'up' };
    const j = new HitJudge([up], cfg);
    expect(hit(j, 2, G, G.slice(2))?.hit).toBe(true);
  });
  it("режим 'any-note' — событию из нескольких нот хватает одной своей ноты", () => {
    const j = new HitJudge([ev(2, 'G')], cfg, { chords: 'any-note' });
    expect(j.expectedChords(2)).toEqual([]);
    expect(j.expected(2)).toEqual(G);
    expect(j.onNote({ time: 2.0, midi: G[3], cents: 0, confidence: 1 })?.hit).toBe(true);
  });
});
