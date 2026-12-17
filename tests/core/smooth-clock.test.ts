import { describe, expect, it } from 'vitest';
import { SmoothClock } from '../../src/audio/clock';

/** Часы звука идут ступеньками около 10 мс, кадры — примерно каждые 8,33 мс с разбросом меток до ±1,5 мс. */
function simulate(seconds: number, opts: { block?: number; refresh?: number; jitter?: number; drop?: number } = {}) {
  // ступенька 10,7 мс: у настоящих устройств размер блока не кратен шагу экрана
  const { block = 0.0107, refresh = 1 / 120, jitter = 0.0015, drop = 0 } = opts;
  const clock = new SmoothClock();
  let seed = 7;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const audioAt = (t: number) => Math.floor(t / block) * block;
  const out: { step: number; frames: number; lag: number }[] = [];
  let vsync = 0, stamp = 0, prev = NaN;
  while (vsync < seconds) {
    const frames = rand() < drop ? 2 : 1;          // иногда кадр выпадает
    vsync += frames * refresh;
    const next = vsync + (rand() - 0.5) * 2 * jitter;
    const dt = next - stamp;
    stamp = next;
    const shown = clock.at(audioAt(vsync), dt);
    if (!Number.isNaN(prev)) out.push({ step: shown - prev, frames, lag: vsync - shown });
    prev = shown;
  }
  return out;
}

describe('плавные часы ленты нот', () => {
  it('идут ровными шагами экрана, хотя часы звука ступенчатые, а метки кадров гуляют', () => {
    const tail = simulate(6).slice(240);          // первые две секунды часы узнают шаг экрана
    const worst = Math.max(...tail.map((f) => Math.abs(f.step - f.frames / 120)));
    expect(worst).toBeLessThan(0.0003);           // было до 10 мс: шаг ленты зависел от ступеньки звука
  });

  it('не уходят от часов звука', () => {
    const tail = simulate(20).slice(600);         // шаг экрана уточняется по двум секундам кадров
    const mean = tail.reduce((a, f) => a + f.lag, 0) / tail.length;
    // часы звука в среднем отстают от настоящего времени на полступеньки — плавные держатся там же
    expect(mean).toBeGreaterThan(0.003);
    expect(mean).toBeLessThan(0.007);
    expect(Math.max(...tail.map((f) => Math.abs(f.lag - mean)))).toBeLessThan(0.002);
  });

  it('выпавший кадр — двойной шаг, без рывка после него', () => {
    const tail = simulate(8, { drop: 0.2 }).slice(240);
    const worst = Math.max(...tail.map((f) => Math.abs(f.step - f.frames / 120)));
    expect(worst).toBeLessThan(0.0005);
  });

  it('на экране 60 Гц шаг вдвое длиннее', () => {
    const tail = simulate(6, { refresh: 1 / 60 }).slice(120);
    expect(Math.max(...tail.map((f) => Math.abs(f.step - 1 / 60)))).toBeLessThan(0.0005);
  });

  it('после паузы или перемотки сразу встают на новое время', () => {
    const clock = new SmoothClock();
    let t = 10;
    for (let i = 0; i < 200; i++) { t += 1 / 60; clock.at(t, 1 / 60); }
    expect(clock.at(t + 3 + 1 / 60, 1 / 60)).toBeCloseTo(t + 3 + 1 / 60, 6);
    expect(clock.at(2, 1 / 60)).toBe(2);
  });
});
