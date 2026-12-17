import { describe, expect, it } from 'vitest';
import { centsOff, fretMidi, midiToFreq, nearestNote, nearestOpenString, noteName, positionsOf } from '../../src/game/music';

describe('музыкальная арифметика', () => {
  it('частоты открытых струн', () => {
    expect(midiToFreq(40)).toBeCloseTo(82.41, 1);
    expect(midiToFreq(64)).toBeCloseTo(329.63, 1);
    expect(midiToFreq(69)).toBe(440);
  });
  it('имена нот', () => {
    expect(noteName(40)).toBe('E2');
    expect(noteName(61)).toBe('C#4');
    expect(nearestNote(110).name).toBe('A2');
  });
  it('центы', () => {
    expect(centsOff(440 * Math.pow(2, 10 / 1200), 69)).toBeCloseTo(10, 6);
    expect(nearestNote(445).cents).toBeCloseTo(19.56, 1);
  });
  it('струна и лад → MIDI (1 — тонкая, 6 — толстая)', () => {
    expect(fretMidi(6, 0)).toBe(40);
    expect(fretMidi(1, 0)).toBe(64);
    expect(fretMidi(6, 3)).toBe(43);
  });
  it('все позиции ноты на грифе (одна нота — несколько мест)', () => {
    const pos = positionsOf(50); // D3
    expect(pos).toEqual(expect.arrayContaining([{ string: 4, fret: 0 }, { string: 5, fret: 5 }, { string: 6, fret: 10 }]));
    expect(positionsOf(64 + 13)).toEqual([]); // выше 12-го лада на первой струне — нет
  });
  it('ближайшая открытая струна для тюнера', () => {
    expect(nearestOpenString(83).label).toBe('E');
    expect(nearestOpenString(246).label).toBe('B');
    expect(nearestOpenString(330).label).toBe('e');
  });
});
