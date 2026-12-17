// Музыкальная арифметика: частоты, ноты, центы, позиции на грифе.
// Струны от первой до шестой идут от самой тонкой (e) к самой толстой (E).

export const A4 = 440;

/** Стандартный строй, MIDI открытых струн от шестой к первой (как `tuning` в chart.json). */
export const STANDARD_TUNING = [40, 45, 50, 55, 59, 64] as const;

/** Подписи струн от первой к шестой — как в табулатуре. */
export const STRING_LABELS = ['e', 'B', 'G', 'D', 'A', 'E'] as const;

/** Акустика: выше 12-го лада не раскладываем. */
export const MAX_FRET = 12;

/** Рабочий диапазон гитары: E2–E6 (82–1320 Гц). */
export const GUITAR_MIN_HZ = 82.41 * 0.97;
export const GUITAR_MAX_HZ = 1318.5 * 1.03;

const NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const midiToFreq = (midi: number) => A4 * Math.pow(2, (midi - 69) / 12);
export const freqToMidi = (hz: number) => 69 + 12 * Math.log2(hz / A4);

/** Отклонение частоты от ноты в центах (+ — выше). */
export const centsOff = (hz: number, midi: number) => 1200 * Math.log2(hz / midiToFreq(midi));

/** «E2», «C#4». */
export function noteName(midi: number, withOctave = true): string {
  const m = Math.round(midi);
  const name = NAMES_SHARP[((m % 12) + 12) % 12];
  return withOctave ? `${name}${Math.floor(m / 12) - 1}` : name;
}

/** Ближайшая нота и отклонение в центах. */
export function nearestNote(hz: number): { midi: number; cents: number; name: string } {
  const midi = Math.round(freqToMidi(hz));
  return { midi, cents: centsOff(hz, midi), name: noteName(midi) };
}

/** MIDI открытой струны: string 1…6. */
export function openMidi(string: number, tuning: readonly number[] = STANDARD_TUNING): number {
  return tuning[6 - string];
}

/** MIDI звука на струне и ладу. */
export function fretMidi(string: number, fret: number, tuning: readonly number[] = STANDARD_TUNING): number {
  return openMidi(string, tuning) + fret;
}

/** Все места на грифе, где берётся эта нота (не выше maxFret). */
export function positionsOf(midi: number, maxFret = MAX_FRET, tuning: readonly number[] = STANDARD_TUNING) {
  const out: { string: number; fret: number }[] = [];
  for (let s = 1; s <= 6; s++) {
    const fret = midi - openMidi(s, tuning);
    if (fret >= 0 && fret <= maxFret) out.push({ string: s, fret });
  }
  return out;
}

/** Ближайшая открытая струна к частоте — для подписи в тюнере. */
export function nearestOpenString(hz: number, tuning: readonly number[] = STANDARD_TUNING) {
  const m = freqToMidi(hz);
  let best = 1;
  let bestD = Infinity;
  for (let s = 1; s <= 6; s++) {
    const d = Math.abs(m - openMidi(s, tuning));
    if (d < bestD) { bestD = d; best = s; }
  }
  const midi = openMidi(best, tuning);
  return { string: best, label: STRING_LABELS[best - 1], midi, cents: centsOff(hz, midi) };
}
