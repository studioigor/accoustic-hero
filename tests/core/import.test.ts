import { describe, expect, it } from 'vitest';
import { type ChartEvent } from '../../src/game/chart';
import { CHORD_SHAPES, chordNotes } from '../../src/game/chord-shapes';
import { chordName } from '../../tools/import/chords.mjs';
import { cleanNotes, dropOvertones, groupEvents } from '../../tools/import/clean.mjs';
import { fingerings, layoutEvents } from '../../tools/import/fretting.mjs';
import { buildLevels, checkOnlyRemoval, estimateGrid, maxPerWindow, powerChord } from '../../tools/import/levels.mjs';
import { DEFAULT_PARAMS, PARAM_DEFS } from '../../tools/import/params.mjs';
import { makeChart } from '../../tools/import/pipeline.mjs';
import type { SrcNote } from '../../tools/import/types.mjs';

const n = (midi: number, t: number, dur = 0.4, vel = 0.8): SrcNote => ({ midi, t, dur, vel });
describe('чистка нот', () => {
  it('убирает ноты вне диапазона гитары, короткие, тихие и призраков — и говорит, за что', () => {
    const src = [n(38, 0), n(40, 0.5), n(76, 1), n(77, 1.5), n(60, 2, 0.03, 0.8), n(60, 2.5, 0.4, 0.1), n(60, 3, 0.03, 0.1), n(60, 3.5)];
    const r = cleanNotes(src);
    expect(r.notes.map((x) => x.midi)).toEqual([40, 76, 60]);
    expect(r.removed).toMatchObject({ range: 2, short: 1, quiet: 1, ghost: 1 });
    expect(r.log.map((l) => l.why)).toEqual(['range', 'range', 'short', 'quiet', 'ghost']);
    expect(r.log[0].text).toContain('D2');
  });
  it('пороги — параметры: с --min-dur 0.02 короткая нота остаётся', () => {
    expect(cleanNotes([n(60, 0, 0.03)], { minDur: 0.02 }).notes).toHaveLength(1);
    expect(cleanNotes([n(60, 0, 0.03)]).notes).toHaveLength(0);
    for (const d of Object.values(PARAM_DEFS)) expect(d.flag).toMatch(/^--[a-z-]+$/);
  });
  it('удар боя с разносом струн — одно событие; следующая нота через 150 мс — уже другое', () => {
    const strum = [43, 47, 50, 55, 59, 67].map((m, i) => n(m, 1 + i * 0.012));
    const r = groupEvents([...strum, n(62, 1.21), n(64, 1.5)]);
    expect(r.events.map((e) => e.notes.length)).toEqual([6, 1, 1]);
    expect(r.events[0].t).toBe(1);
  });
  it('не больше шести нот одновременно: лишние (самые тихие) убираются', () => {
    const eight = [40, 45, 50, 55, 59, 64, 67, 71].map((m, i) => n(m, 2, 0.4, i === 6 || i === 7 ? 0.3 : 0.8));
    const r = groupEvents(eight);
    expect(r.events[0].notes.map((x) => x.midi)).toEqual([40, 45, 50, 55, 59, 64]);
    expect(r.removed).toBe(2);
  });
  it('обертон от Basic Pitch (та же нота на октаву выше и тише) убирается у одиночной ноты, а в аккорде октавы остаются', () => {
    const solo = dropOvertones([n(55, 1, 0.5, 0.8), n(67, 1.005, 0.5, 0.4)]);
    expect(solo.notes.map((x) => x.midi)).toEqual([55]);
    const chord = dropOvertones([43, 47, 50, 55, 59, 67].map((m, i) => n(m, 1 + i * 0.01, 0.5, m === 67 ? 0.4 : 0.8)));
    expect(chord.notes).toHaveLength(6);
  });
});

describe('раскладка по струнам и ладам', () => {
  const lay = (seq: number[][], gap = 0.5) => layoutEvents(seq.map((midis, i) => ({ t: i * gap, midis })));
  const tab = (l: ReturnType<typeof lay>) => l.map((e) => e.notes.map((x) => `${x.string}:${x.fret}`).join(' '));

  it('гамма до мажор ложится в первую позицию с открытыми струнами', () => {
    const l = lay([48, 50, 52, 53, 55, 57, 59, 60].map((m) => [m]));
    expect(tab(l)).toEqual(['5:3', '4:0', '4:2', '4:3', '3:0', '3:2', '2:0', '2:1']);
  });
  it('обычные открытые аккорды ложатся в свои привычные аппликатуры (G = 3-2-0-0-0-3)', () => {
    const names = ['G', 'C', 'D', 'Em', 'Am', 'E', 'A', 'Dm', 'E5', 'A5', 'D5', 'G5', 'C5', 'F5'];
    for (const name of names) {
      const want = chordNotes(name);
      const l = lay([want.map((x) => x.midi)]);
      expect(l[0].notes, name).toEqual(want);
    }
    // и подряд, как в песне: рука не уезжает
    const seq = ['G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C'];
    const l = lay(seq.map((s) => chordNotes(s).map((x) => x.midi)), 0.6);
    seq.forEach((s, i) => expect(l[i].notes, `${s} №${i}`).toEqual(chordNotes(s)));
    // Другие аппликатуры для проверки: Fmaj7 = x-x-3-2-1-0, Bm7 = x-2-0-2-0-2, баррэ F = 1-3-3-2-1-1
    expect(tab(lay([[53, 57, 60, 64]]))).toEqual(['4:3 3:2 2:1 1:0']);
    expect(tab(lay([[47, 50, 57, 59, 66]]))).toEqual(['5:2 4:0 3:2 2:0 1:2']);
    expect(tab(lay([[41, 48, 53, 57, 60, 65]]))).toEqual(['6:1 5:3 4:3 3:2 2:1 1:1']);
    expect(Object.keys(CHORD_SHAPES).length).toBeGreaterThanOrEqual(names.length);
  });
  it('мелодия со скачком: рука переезжает один раз, а не скачет туда-сюда', () => {
    // ми-фа#-соль на первой струне внизу, потом си-до-ре вверху (7–10 лады) и обратно
    const l = lay([[64], [66], [67], [71], [72], [74], [72], [71], [67], [66], [64]], 0.3);
    const pos = l.map((e) => e.pos);
    let moves = 0;
    for (let i = 1; i < pos.length; i++) if (pos[i] !== pos[i - 1]) moves++;
    expect(moves).toBeLessThanOrEqual(2); // вверх и обратно
    for (const e of l) expect(e.notes[0].fret).toBeLessThanOrEqual(12);
    // верхние три ноты — в одной позиции, растяжка не больше четырёх ладов
    const hi = l.slice(3, 8).map((e) => e.notes[0].fret);
    expect(Math.max(...hi) - Math.min(...hi)).toBeLessThanOrEqual(3);
  });
  it('не выше 12-го лада, одна нота на струну, растяжка в аккорде не больше четырёх ладов', () => {
    expect(tab(lay([[76]]))).toEqual(['1:12']);
    for (const midis of [[40, 47, 52, 56, 59, 64], [45, 52, 57, 61, 64], [43, 50, 55, 59, 62, 67], [52, 59, 64, 68, 71, 76]]) {
      for (const shape of fingerings(midis)) {
        expect(new Set(shape.map((x) => x.string)).size).toBe(shape.length);
        const fr = shape.filter((x) => x.fret > 0).map((x) => x.fret);
        if (fr.length) expect(Math.max(...fr) - Math.min(...fr)).toBeLessThanOrEqual(3);
        for (const x of shape) expect(x.fret).toBeLessThanOrEqual(12);
      }
    }
  });
  it('три ноты, которые есть только на шестой струне, вместе не взять: лишние убираются и об этом сказано', () => {
    const l = lay([[40, 41, 42]]);
    expect(l[0].notes.length).toBe(1);
    expect(l[0].dropped.length).toBe(2);
    const made = makeChart({ title: 'x', bpm: 100, duration: 5, midiNotes: [n(40, 1), n(41, 1), n(42, 1)], now: '2025-01-01T00:00:00Z' });
    expect(made.chart.import.removed.unplaced).toBe(2);
    expect(made.doubts.some((d) => d.text.includes('не уложилась'))).toBe(true);
  });
  it('имена аккордов: G, Em, Bm7, A5, Fmaj7', () => {
    const name = (m: number[]) => chordName(m)?.name;
    expect(name([43, 47, 50, 55, 59, 67])).toBe('G');
    expect(name([40, 47, 52, 55, 59, 64])).toBe('Em');
    expect(name([47, 50, 57, 59, 66])).toBe('Bm7');
    expect(name([45, 52, 57])).toBe('A5');
    expect(name([53, 57, 60, 64])).toBe('Fmaj7');
    expect(name([60])).toBeUndefined();
  });
});

describe('уровни сложности', () => {
  it('пауэр-корд — тоника, квинта и октава из нот самого аккорда', () => {
    const pc = (name: string, root: number) => powerChord(chordNotes(name), root).map((x) => x.midi);
    expect(pc('G', 7)).toEqual([43, 50, 55]);
    expect(pc('D', 2)).toEqual([50, 57, 62]);
    expect(pc('Em', 4)).toEqual([40, 47, 52]);
    expect(pc('Am', 9)).toEqual([45, 52, 57]);
    expect(pc('C', 0)).toEqual([48, 55, 60]);
    // удар вверх по четырём тонким струнам ля мажора (E3 A3 C#4 E4): баса нет — тоника и две квинты
    expect(powerChord([{ midi: 52 }, { midi: 57 }, { midi: 61 }, { midi: 64 }], 9).map((x) => x.midi)).toEqual([52, 57, 64]);
  });
  it('быстрый пассаж шестнадцатыми: medium прорежен, easy — не чаще двух в секунду, всё — только удалением', () => {
    // 100 BPM: четыре такта шестнадцатых (0,15 с) по гамме, на первую долю каждого такта — аккорд
    const hard: (ChartEvent & { root?: number })[] = [];
    const scale = [48, 50, 52, 53, 55, 57, 59, 60];
    const lay = layoutEvents(Array.from({ length: 64 }, (_, i) => ({ t: 1 + i * 0.15, midis: i % 16 === 0 ? chordNotes('C').map((x) => x.midi) : [scale[i % 8]] })));
    lay.forEach((l, i) => hard.push({ t: Math.round((1 + i * 0.15) * 1000) / 1000, dur: 0.14, notes: l.notes, ...(i % 16 === 0 ? { name: 'C', root: 0 } : null) }));
    const { levels, grid } = buildLevels(hard, 100);
    expect(checkOnlyRemoval(levels)).toEqual([]);
    expect(levels.hard).toHaveLength(64);
    expect(levels.medium.length).toBeLessThan(40);
    expect(levels.medium.length).toBeGreaterThan(25);
    expect(maxPerWindow(levels.hard)).toBeGreaterThanOrEqual(6);
    expect(maxPerWindow(levels.medium)).toBeLessThanOrEqual(Math.ceil(1 / DEFAULT_PARAMS.mediumMinGap));
    expect(maxPerWindow(levels.easy)).toBeLessThanOrEqual(2);
    for (let i = 1; i < levels.easy.length; i++) expect(levels.easy[i].t - levels.easy[i - 1].t).toBeGreaterThanOrEqual(0.5 - 1e-9);
    // аккорд на первой доле: в medium — три ноты, в easy — одна басовая (до на пятой струне)
    expect(levels.medium[0].notes.map((x) => x.midi)).toEqual([48, 55, 60]);
    expect(levels.easy[0].notes).toEqual([{ string: 5, fret: 3, midi: 48 }]);
    expect(levels.easy[0].name).toBe('C');
    // easy стоит на долях сетки, найденной по самим атакам (фаза 1,0 с, а не 0)
    expect(Math.abs(grid.bpm - 100)).toBeLessThan(0.2);
    for (const e of levels.easy) { const x = ((e.t - 1) / 0.6) % 1; expect(Math.min(x, 1 - x)).toBeLessThan(0.05); }
  });
  it('проверка «только удаление» ловит добавленную, сдвинутую и переложенную ноту', () => {
    const ev = (t: number, midi: number, string = 1): ChartEvent => ({ t, dur: 0.3, notes: [{ string, fret: midi - [0, 64, 59, 55, 50, 45, 40][string], midi }] });
    const hard = [ev(1, 64), ev(2, 66), ev(3, 67)];
    expect(checkOnlyRemoval({ hard, medium: [ev(1, 64), ev(3, 67)], easy: [ev(3, 67)] })).toEqual([]);
    expect(checkOnlyRemoval({ hard, medium: [ev(1, 64), ev(2.5, 66)], easy: [] }).join()).toContain('нет в hard');
    expect(checkOnlyRemoval({ hard, medium: [ev(1, 65)], easy: [] }).join()).toContain('нет в hard');
    expect(checkOnlyRemoval({ hard, medium: [ev(1, 64, 2)], easy: [] }).join()).toContain('нет в hard');
    expect(checkOnlyRemoval({ hard, medium: [ev(1, 64)], easy: [ev(2, 66)] }).join()).toContain('нет в medium');
  });
  it('сетка долей: темп из song.json, фаза — по атакам; неточный темп поправляется', () => {
    const ev = Array.from({ length: 120 }, (_, i) => ({ t: 0.37 + i * (60 / 96.4) / 2, w: i % 2 ? 1 : 2 }));
    const g = estimateGrid(ev, 96);
    expect(Math.abs(g.bpm - 96.4)).toBeLessThan(0.05);
    expect(g.fit).toBeGreaterThan(0.95);
    const ph = ((g.phase - 0.37) / g.period) % 1;
    expect(Math.min(Math.abs(ph), 1 - Math.abs(ph))).toBeLessThan(0.05);
  });
});
