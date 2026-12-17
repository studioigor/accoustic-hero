import { describe, expect, it } from 'vitest';
import { PitchTracker } from '../../src/audio/pitch';
import { midiToFreq, STANDARD_TUNING } from '../../src/game/music';
import { TuningSession } from '../../src/game/tuning-session';

describe('Тюнер с потоком звука', () => {
  it.each([44100, 48000])('открытые струны при %i Гц, затем расстройка одной струны', sr => {
    const session = new TuningSession();
    const tracker = new PitchTracker(sr);
    const locks: number[] = [], unlocks: number[] = [];
    let completions = 0;
    function play(midi: number, cents: number) {
      const step = 2 * Math.PI * midiToFreq(midi + cents / 100) / sr;
      const audio = Float32Array.from({ length: sr }, (_, i) => 0.3 * Math.sin(i * step) + 0.1 * Math.sin(i * 2 * step));
      for (let i = 0; i < sr; i += 128) {
        const chunk = audio.subarray(i, i + 128);
        tracker.push(chunk);
        const event = session.update(tracker.read(), chunk.length / sr);
        if (event.locked) locks.push(event.locked);
        if (event.unlocked) unlocks.push(event.unlocked);
        if (event.allTuned) completions++;
      }
    }
    play(40, 11);
    expect(session.tunedCount).toBe(0);
    for (const midi of STANDARD_TUNING) play(midi, 0);
    expect(locks).toEqual([6, 5, 4, 3, 2, 1]);
    expect(completions).toBe(1);
    play(64, -20);
    expect(unlocks).toEqual([1]);
    expect(session.tunedCount).toBe(5);
    play(64, -3);
    expect(completions).toBe(2);
    session.reset();
    expect(session.tunedCount).toBe(0);
    expect(session.active).toBeNull();
  });

  it('краткий звук, пауза и ещё один краткий звук не засчитываются', () => {
    const session = new TuningSession();
    const input = { midi: 55, cents: 4, stable: true };
    session.update(input, 0.4);
    session.update({ ...input, stable: false }, 0.05);
    expect(session.update(input, 0.4).locked).toBeNull();
    expect(session.update(input, 0.25).locked).toBe(3);
  });
});
