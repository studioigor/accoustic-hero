import { describe, expect, it } from 'vitest';
import { STRUM_01, STRUM_BARS, parseStrumBars } from '../../src/game/charts/strum-01';
import { OPEN_CHART, OPEN_NAMES, OPEN_WRONG_CHART, POWER_CHART } from '../../src/game/charts/chord-sets';
import { chartEnd } from '../../src/game/charts/riff-01';
import { validateChart } from '../../src/game/chart';
import { chordNotes } from '../../src/game/chord-shapes';

describe('Strum 01 — ручной чарт боя', () => {
  const ev = STRUM_01.levels.hard;
  it('формат chart.json без ошибок', () => expect(validateChart(STRUM_01)).toEqual([]));
  it('49 ударов: 4 аккорда целиком, 24 удара боя, 20 пауэр-кордов, финальный G', () => {
    expect(ev.length).toBe(49);
    expect(ev.filter((e) => e.dur > 2).length).toBe(5);
    expect(ev.filter((e) => /5$/.test(e.name ?? '')).length).toBe(20);
    expect(ev[0].t).toBe(5);
    expect(chartEnd(ev)).toBeCloseTo(5 + 13 * 8 * (60 / 90 / 2), 2);
  });
  it('каждый удар — аккорд из 3–6 нот, направление только «вниз» или «вверх»', () => {
    for (const e of ev) {
      expect(e.notes.length).toBeGreaterThanOrEqual(3);
      expect(['down', 'up']).toContain(e.dir);
    }
  });
  it('непонятный такт — ошибка простыми словами', () => {
    expect(() => parseStrumBars(['G  d.du'], 90, 0)).toThrow(/не понял такт/);
    expect(STRUM_BARS.length).toBe(13);
  });
});

describe('чарты под записи chords-open и chords-power', () => {
  it('формат без ошибок', () => {
    for (const c of [OPEN_CHART, POWER_CHART, OPEN_WRONG_CHART]) expect(validateChart(c)).toEqual([]);
  });
  it('в «чужом» чарте у каждой пары не больше двух общих нот', () => {
    OPEN_WRONG_CHART.levels.hard.forEach((e, i) => {
      const played = new Set(chordNotes(OPEN_NAMES[i]).map((n) => n.midi));
      expect(e.notes.filter((n) => played.has(n.midi)).length).toBeLessThanOrEqual(2);
    });
  });
});
