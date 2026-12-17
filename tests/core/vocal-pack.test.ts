import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundled, instrumentals } from '../lib/setlist';
import { validateChart, type Chart, LEVELS } from '../../src/game/chart';

const root = join(import.meta.dirname, '../../songs');

describe('Встроенные партии', () => {
  it.each(bundled)('%s — три вложенные партии с отдельными гитарами на всех скоростях', slug => {
    const file = (p: string) => join(root, slug, p);
    const chart: Chart = JSON.parse(readFileSync(file('chart.json'), 'utf8'));
    const song = JSON.parse(readFileSync(file('song.json'), 'utf8'));
    expect(validateChart(chart)).toEqual([]);
    expect(song.title).toBe(chart.title);
    expect(song.bpm).toBe(chart.bpm);
    expect(song.model).toBe('google/lyria-4');
    expect(chart.tuning).toEqual([40, 45, 50, 55, 59, 64]);
    if (!instrumentals.has(slug)) {
      expect(readFileSync(file('lyrics.lrc'), 'utf8')).toMatch(/\[\d+:\d+\.\d+\][A-Za-z]/);
    }
    for (const [i, level] of LEVELS.entries()) {
      const events = chart.levels[level];
      expect(events.length).toBeGreaterThan(0);
      const key = ['guitarEasy', 'guitarMedium', 'guitar'][i];
      for (const speed of ['', '75', '50']) {
        for (const part of ['backing', key]) expect(statSync(file(chart.audio[part + speed])).size).toBeGreaterThan(1000);
      }
      const harder = i < 2 ? chart.levels[LEVELS[i+1]] : undefined;
      if (harder) expect(harder.length).toBeGreaterThan(events.length);
      events.forEach((e, k) => {
        if (k) expect(e.t - events[k-1].t).toBeGreaterThanOrEqual([.5, .3, .17][i]);
        expect(e.notes.length).toBeLessThanOrEqual([1, 3, 6][i]);
        expect(e.t + e.dur).toBeLessThanOrEqual(chart.duration as number);
        if (harder) {
          const parent = harder.find(ev => ev.t === e.t);
          expect(parent?.dur).toBe(e.dur);
          expect(parent?.notes).toEqual(expect.arrayContaining(e.notes));
        }
        for (const note of e.notes) {
          expect(Number.isInteger(note.fret)).toBe(true);
          expect(note.midi).toBe(chart.tuning[6 - note.string] + note.fret);
        }
      });
    }
  });
});
