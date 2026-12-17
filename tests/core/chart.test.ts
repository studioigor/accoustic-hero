import { describe, expect, it } from 'vitest';
import { validateChart } from '../../src/game/chart';
import { RIFF_01 } from '../../src/game/charts/riff-01';

const riff = () => structuredClone(RIFF_01);

describe('формат chart.json', () => {
  it('тестовый рифф — правильный чарт', () => {
    expect(validateChart(riff())).toEqual([]);
  });
  it('ловит ошибки', () => {
    const c = riff();
    c.levels.hard[3].notes[0].midi += 1;
    c.levels.hard[5].t = -1;
    c.bpm = 0;
    const errs = validateChart(c);
    expect(errs.some((e) => e.includes('bpm'))).toBe(true);
    expect(errs.some((e) => e.includes('не совпадает'))).toBe(true);
    expect(errs.some((e) => e.includes('t должно'))).toBe(true);
  });
});
