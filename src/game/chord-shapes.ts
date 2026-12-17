// Аппликатуры аккордов: лады от 6-й струны к 1-й, null — струна не звучит.
import type { ChartNote } from './chart';
import { STANDARD_TUNING, fretMidi } from './music';

export const CHORD_SHAPES: Record<string, (number | null)[]> = {
  E: [0, 2, 2, 1, 0, 0], A: [null, 0, 2, 2, 2, 0], D: [null, null, 0, 2, 3, 2], G: [3, 2, 0, 0, 0, 3],
  C: [null, 3, 2, 0, 1, 0], Am: [null, 0, 2, 2, 1, 0], Em: [0, 2, 2, 0, 0, 0], Dm: [null, null, 0, 2, 3, 1],
  E5: [0, 2, 2, null, null, null], A5: [null, 0, 2, 2, null, null], D5: [null, null, 0, 2, 3, null],
  G5: [3, 5, 5, null, null, null], C5: [null, 3, 5, 5, null, null], F5: [1, 3, 3, null, null, null],
};

/** Пальцы для диаграммы аккорда (1 — указательный … 4 — мизинец), от 6-й струны к 1-й; 0/null — нет пальца. */
export const CHORD_FINGERS: Record<string, (number | null)[]> = {
  E: [0, 2, 3, 1, 0, 0], A: [null, 0, 1, 2, 3, 0], D: [null, null, 0, 1, 3, 2], G: [2, 1, 0, 0, 0, 3],
  C: [null, 3, 2, 0, 1, 0], Am: [null, 0, 2, 3, 1, 0], Em: [0, 2, 3, 0, 0, 0], Dm: [null, null, 0, 2, 3, 1],
  E5: [0, 1, 2, null, null, null], A5: [null, 0, 1, 2, null, null], D5: [null, null, 0, 1, 3, null],
  G5: [1, 3, 4, null, null, null], C5: [null, 1, 3, 4, null, null], F5: [1, 3, 4, null, null, null],
};

/** Пауэр-корд: две-три ноты (тоника, квинта, октава), без терции — ни мажор, ни минор. */
export const isPowerChord = (name: string) => /5$/.test(name);

/** Ноты аккорда в формате чарта, от толстой струны к тонкой. */
export function chordNotes(name: string, tuning: readonly number[] = STANDARD_TUNING): ChartNote[] {
  const shape = CHORD_SHAPES[name];
  if (!shape) throw new Error(`не знаю аккорд «${name}»`);
  const out: ChartNote[] = [];
  shape.forEach((fret, i) => { if (fret != null) out.push({ string: 6 - i, fret, midi: fretMidi(6 - i, fret, tuning) }); });
  return out;
}
