// Тестовый рифф в ми миноре, 96 BPM.
// Каждая строка — такт 4/4. Нота: «струна:лад» и длительность: e — восьмая, q — четверть, h — половинная.
// Струны как в табулатуре: 1 — тонкая (e), 6 — толстая (E). Первая нота — на 5-й секунде: 4 щелчка отсчёта.
import type { Chart, ChartEvent } from '../chart';
import { STANDARD_TUNING, fretMidi } from '../music';

export const RIFF_BPM = 96;
export const RIFF_START = 5;

export const RIFF_BARS = [
  '6:0q 6:3e 5:0e 5:2q 4:0q',
  '4:2e 4:0e 5:2q 5:0q 6:3q',
  '6:0q 6:3e 5:0e 5:2q 4:0e 4:2e',
  '3:0q 4:4q 4:2h',
  '6:0q 6:3e 5:0e 5:2q 4:0q',
  '4:2e 4:0e 5:2q 5:0q 6:3q',
  '6:0q 6:3e 5:0e 5:2q 4:0e 4:2e',
  '3:0q 3:2q 2:0h',
];

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Разбор строк такта в события чарта. */
export function parseBars(bars: string[], bpm: number, start: number): ChartEvent[] {
  const q = 60 / bpm;
  const len: Record<string, number> = { e: q / 2, q, h: q * 2, w: q * 4 };
  const out: ChartEvent[] = [];
  let t = start;
  for (const bar of bars) {
    for (const tok of bar.trim().split(/\s+/)) {
      const m = /^([1-6]):(\d{1,2})([eqhw])$/.exec(tok);
      if (!m) throw new Error(`не понял ноту «${tok}» в такте «${bar}»`);
      const string = +m[1], fret = +m[2], d = len[m[3]];
      out.push({ t: r3(t), dur: r3(d), notes: [{ string, fret, midi: fretMidi(string, fret) }] });
      t += d;
    }
  }
  return out;
}

const events = parseBars(RIFF_BARS, RIFF_BPM, RIFF_START);

export const RIFF_01: Chart = {
  title: 'Riff 01',
  bpm: RIFF_BPM,
  offsetMs: 0,
  tuning: [...STANDARD_TUNING],
  audio: { backing: '', guitar: '' },
  levels: { hard: events, medium: events, easy: events },
};

/** Конец песни (сек): последняя нота + её длительность. */
export const chartEnd = (ev: ChartEvent[]) => (ev.length ? ev[ev.length - 1].t + ev[ev.length - 1].dur : 0);
