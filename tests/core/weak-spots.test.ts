import { describe, expect, it } from 'vitest';
import type { ChartEvent } from '../../src/game/chart';
import type { Judgment } from '../../src/game/judge';
import { weakSpots } from '../../src/game/weak-spots';

const note = (t: number, string: number, name?: string): ChartEvent => ({ t, dur: 0.2, notes: name ? [{ string: 5, fret: 3, midi: 48 }, { string: 4, fret: 2, midi: 52 }] : [{ string, fret: 2, midi: 50 }], name });
const j = (i: number, ev: ChartEvent, hit: boolean, deltaMs: number | null = hit ? 5 : null, grade?: Judgment['grade']): Judgment => ({
  index: i, event: ev, hit, grade: grade ?? (hit ? 'perfect' : 'miss'), deltaMs, cents: 0, playedMidi: null, at: ev.t,
});

describe('слабые места', () => {
  // 96 BPM → кусок 4 такта = 10 с. Ноты каждые 0,5 с на 40 секунд.
  const events = Array.from({ length: 80 }, (_, i) => note(2 + i * 0.5, (i % 3) + 1));

  it('всё чисто — слабых мест нет, совет про уровень выше', () => {
    const r = weakSpots(events, events.map((e, i) => j(i, e, true)), { bpm: 96 });
    expect(r.sections.length).toBe(4);
    expect(r.sections.every((s) => s.acc === 1)).toBe(true);
    expect(r.spots).toEqual([]);
    expect(r.advice).toMatch(/уровень выше/);
  });

  it('провальный кусок находится со временем', () => {
    // всё мимо с 22 до 32 секунды (третий кусок)
    const js = events.map((e, i) => j(i, e, !(e.t >= 22 && e.t < 32)));
    const r = weakSpots(events, js, { bpm: 96 });
    expect(r.sections[2].acc).toBe(0);
    expect(r.spots[0].kind).toBe('section');
    expect(r.spots[0].text).toBe('0:22–0:32: 0 из 20');
    expect(r.spots[0].start).toBeCloseTo(22);
    expect(r.advice).toMatch(/0:22–0:32/);
  });

  it('одна струна сыплется', () => {
    const js = events.map((e, i) => j(i, e, e.notes[0].string !== 3 || i % 4 === 0));
    const r = weakSpots(events, js, { bpm: 96 });
    expect(r.spots.some((s) => s.kind === 'string' && s.text.startsWith('струна G'))).toBe(true);
  });

  it('аккорд сыплется', () => {
    const ev = [...events.slice(0, 40), ...Array.from({ length: 8 }, (_, k) => note(30 + k, 0, k % 2 ? 'C' : 'G'))];
    const js = ev.map((e, i) => j(i, e, e.name !== 'C'));
    const r = weakSpots(ev, js, { bpm: 96 });
    expect(r.spots.some((s) => s.text === 'аккорд C: 0 из 4')).toBe(true);
    expect(r.spots.some((s) => s.text.startsWith('аккорд G'))).toBe(false);
  });

  it('тайминг уехал без калибровки — совет пройти калибровку', () => {
    const js = events.map((e, i) => j(i, e, true, 48));
    const r = weakSpots(events, js, { bpm: 96, calibrated: false });
    expect(r.spots[0]).toMatchObject({ kind: 'timing', text: 'в среднем позже на 48 мс' });
    expect(r.advice).toMatch(/калибровк/);
    expect(weakSpots(events, js, { bpm: 96, calibrated: true }).advice).toMatch(/раньше/);
  });

  it('вышли из песни раньше — неоценённое не считается промахом', () => {
    const js = events.slice(0, 30).map((e, i) => j(i, e, true));
    const r = weakSpots(events, js, { bpm: 96 });
    expect(r.spots).toEqual([]);
    expect(r.sections[3].total).toBe(0);
  });

  it('ничего не сыграно', () => {
    expect(weakSpots(events, [], { bpm: 96 }).advice).toMatch(/не сыграна/);
  });
});
