import { describe, expect, it } from 'vitest';
import { RIFF_01, chartEnd } from '../../src/game/charts/riff-01';
import { validateChart } from '../../src/game/chart';

describe('рифф 01 — ручной чарт', () => {
  it('формат chart.json без ошибок', () => {
    expect(validateChart(RIFF_01)).toEqual([]);
  });
  it('38 нот, первая на 5-й секунде, конец на 25-й', () => {
    expect(RIFF_01.levels.hard.length).toBe(38);
    expect(RIFF_01.levels.hard[0].t).toBe(5);
    expect(chartEnd(RIFF_01.levels.hard)).toBeCloseTo(25, 2);
  });
});
