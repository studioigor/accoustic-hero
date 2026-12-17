// Тестовые последовательности открытых аккордов и пауэр-аккордов.
// Каждый аккорд играется одним ударом вниз. Первый удар на 0,5 с, интервал 2,6 с.
// В OPEN_WRONG_CHART на тех же долях звучат аккорды с минимумом общих нот.
import type { Chart, ChartEvent } from '../chart';
import { STANDARD_TUNING } from '../music';
import { chordNotes } from '../chord-shapes';

export const OPEN_NAMES = ['E', 'A', 'D', 'G', 'C', 'Am', 'Em', 'Dm'];
export const POWER_NAMES = ['E5', 'A5', 'D5', 'G5', 'C5', 'F5'];
/** Что игра ждёт вместо OPEN_NAMES в «чужом» чарте: у каждой пары 0–2 общих ноты. */
export const OPEN_WRONG_NAMES = ['D', 'G', 'E', 'C', 'A', 'Dm', 'A', 'E'];

export function chordSetEvents(names: string[], start = 0.5, step = 2.6, dur = 2.2): ChartEvent[] {
  return names.map((name, i) => ({ t: Math.round((start + i * step) * 1000) / 1000, dur, notes: chordNotes(name), name, dir: 'down' as const }));
}

const chart = (title: string, ev: ChartEvent[]): Chart => ({
  title, bpm: 60 / 2.6 * 1, offsetMs: 0, tuning: [...STANDARD_TUNING], audio: { backing: '', guitar: '' }, levels: { hard: ev, medium: ev, easy: ev },
});

export const OPEN_CHART = chart('Открытые аккорды', chordSetEvents(OPEN_NAMES));
export const POWER_CHART = chart('Пауэр-корды', chordSetEvents(POWER_NAMES));
export const OPEN_WRONG_CHART = chart('Чужие аккорды', chordSetEvents(OPEN_WRONG_NAMES));
