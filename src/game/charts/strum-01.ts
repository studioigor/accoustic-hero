// Тестовый чарт для проверки аккордов и боя. 90 BPM, 4/4.
// Каждая строка — такт: «аккорд  рисунок». Рисунок — 8 восьмых: d — удар вниз, u — вверх, . — пауза;
// «w» — один удар на весь такт (аккорд звенит). Направление только рисуется — игра его не проверяет:
// каждый удар — отдельная атака, засчитывается «N нот аккорда из M».
// Первый удар — на 5-й секунде: перед ним 4 щелчка отсчёта.
import type { Chart, ChartEvent } from '../chart';
import { STANDARD_TUNING } from '../music';
import { chordNotes } from '../chord-shapes';

export const STRUM_BPM = 90;
export const STRUM_START = 5;

export const STRUM_BARS = [
  // часть 1: аккорд целиком — один удар, звенит такт
  'G  w', 'C  w', 'D  w', 'Em w',
  // часть 2: бой «вниз | вниз-вверх | вверх-вниз-вверх»
  'G  d.du.udu', 'C  d.du.udu', 'D  d.du.udu', 'Em d.du.udu',
  // часть 3: пауэр-корды, «чух — чух — чух-чух-чух»
  'E5 d.d.ddd.', 'G5 d.d.ddd.', 'A5 d.d.ddd.', 'C5 d.d.ddd.',
  // финал
  'G  w',
];

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Разбор тактов в события чарта. */
export function parseStrumBars(bars: string[], bpm: number, start: number): ChartEvent[] {
  const e8 = 60 / bpm / 2, bar = e8 * 8;
  const out: ChartEvent[] = [];
  bars.forEach((line, b) => {
    const m = /^(\S+)\s+(w|[du.]{8})$/.exec(line.trim());
    if (!m) throw new Error(`не понял такт «${line}»`);
    const [, name, pat] = m;
    const notes = chordNotes(name);
    const t0 = start + b * bar;
    if (pat === 'w') { out.push({ t: r3(t0), dur: r3(bar), notes, name, dir: 'down' }); return; }
    const hits = [...pat].map((c, i) => ({ c, i })).filter((x) => x.c !== '.');
    hits.forEach((x, k) => {
      const next = k + 1 < hits.length ? hits[k + 1].i : 8;
      out.push({ t: r3(t0 + x.i * e8), dur: r3((next - x.i) * e8), notes, name, dir: x.c === 'u' ? 'up' : 'down' });
    });
  });
  return out;
}

const events = parseStrumBars(STRUM_BARS, STRUM_BPM, STRUM_START);

export const STRUM_01: Chart = {
  title: 'Strum 01',
  bpm: STRUM_BPM,
  offsetMs: 0,
  tuning: [...STANDARD_TUNING],
  audio: { backing: '', guitar: '' },
  levels: { hard: events, medium: events, easy: events },
};
