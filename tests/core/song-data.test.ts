import { describe, expect, it } from 'vitest';
import type { Chart, ChartEvent } from '../../src/game/chart';
import { audioFiles, chordShapes, levelStats, listSignature, scaleEvents } from '../../src/ui/songs/song-data';

const ev = (t: number, strings: number[] = [1], name?: string): ChartEvent => ({ t, dur: 0.25, name, notes: strings.map((s) => ({ string: s, fret: 0, midi: [64, 59, 55, 50, 45, 40][s - 1] })) });

describe('меню песен: счёт по чарту', () => {
  it('нот в секунду: среднее от первой ноты до последней и максимум в любом окне в одну секунду', () => {
    const st = levelStats([ev(10), ev(10.5), ev(11), ev(11.4), ev(11.8), ev(14)]);
    expect(st.events).toBe(6);
    expect(st.perSec).toBeCloseTo(6 / 4, 5);
    expect(st.maxPerSec).toBe(3); // 11,0 · 11,4 · 11,8 — а 10,5 и 11,5… в одно окно длиной ровно секунду не входят
    expect(levelStats([ev(1), ev(1.5), ev(2), ev(2.5)]).maxPerSec).toBe(2); // ровно через 0,5 с — не больше двух в секунду
    expect(levelStats([]).maxPerSec).toBe(0);
  });

  it('скорость 75 и 50 %: времена и длительности растягиваются, ноты те же', () => {
    const src = [ev(3, [6, 5]), ev(6)];
    expect(scaleEvents(src, 100)).toBe(src);
    const half = scaleEvents(src, 50);
    expect(half.map((e) => e.t)).toEqual([6, 12]);
    expect(half[0].dur).toBeCloseTo(0.5);
    expect(half[0].notes).toEqual(src[0].notes);
    expect(scaleEvents(src, 75)[1].t).toBeCloseTo(8);
  });

  it('аудио на скорости: замедленные файлы — из chart.audio, нет их — честно «нет»', () => {
    const chart = { audio: { backing: 'backing.ogg', guitar: 'guitar.ogg', backing75: 'backing-75.ogg', guitar75: 'guitar-75.ogg' } } as unknown as Chart;
    expect(audioFiles(chart, 'my-song', 100)).toEqual({ backing: './songs/my-song/backing.ogg', guitar: './songs/my-song/guitar.ogg', missing: false });
    expect(audioFiles(chart, 'my-song', 75).guitar).toBe('./songs/my-song/guitar-75.ogg');
    expect(audioFiles(chart, 'my-song', 50).missing).toBe(true);
  });

  it('выбирает гитарную партию уровня на той же скорости, что и минусовка', () => {
    const chart: Chart = {
      title: 'Song', bpm: 100, offsetMs: 0, tuning: [40, 45, 50, 55, 59, 64], levels: { easy: [], medium: [], hard: [] },
      audio: {
        backing: 'back.ogg', backing75: 'back-75.ogg', backing50: 'back-50.ogg',
        guitar: 'full.ogg', guitar75: 'full-75.ogg', guitar50: 'full-50.ogg',
        guitarEasy: 'studio/easy.ogg', guitarEasy75: 'easy-75.ogg', guitarEasy50: 'easy-50.ogg',
        guitarMedium: 'studio/medium.ogg', guitarMedium75: 'medium-75.ogg', guitarMedium50: 'medium-50.ogg',
      },
    };
    for (const level of ['easy', 'medium', 'hard'] as const) {
      const part = level === 'hard' ? 'full' : level;
      const normal = level === 'hard' ? 'full.ogg' : `studio/${level}.ogg`;
      expect(audioFiles(chart, 'song', 100, level).guitar).toBe(`./songs/song/${normal}`);
      for (const speed of [50, 75] as const) {
        expect(audioFiles(chart, 'song', speed, level)).toEqual({
          backing: `./songs/song/back-${speed}.ogg`, guitar: `./songs/song/${part}-${speed}.ogg`, missing: false,
        });
      }
    }
    expect(audioFiles(chart, 'song', 100).guitar).toBe('./songs/song/full.ogg');
    delete chart.audio.guitarMedium75;
    expect(audioFiles(chart, 'song', 75, 'medium').guitar).toBe('./songs/song/full-75.ogg');
    delete chart.audio.guitar75;
    expect(audioFiles(chart, 'song', 75, 'medium').missing).toBe(true);
  });

  it('диаграмма аккорда берётся из самой песни: самое полное событие с этим именем', () => {
    const chart = { levels: { hard: [ev(1, [4, 3, 2, 1], 'D'), ev(2, [6, 5, 4, 3, 2, 1], 'G'), ev(3, [4, 3, 2, 1], 'G'), ev(4)] } } as unknown as Chart;
    const shapes = chordShapes(chart);
    expect(shapes.get('D')).toEqual([null, null, 0, 0, 0, 0]);
    expect(shapes.get('G')).toEqual([0, 0, 0, 0, 0, 0]);
    expect(shapes.size).toBe(2);
  });

  it('для раздельных партий на диаграмме остаются только струны выбранного уровня', () => {
    const chart = {
      audio: { guitarEasy: 'easy.ogg', guitarMedium: 'medium.ogg' },
      levels: { hard: [ev(1, [6,5,4,3,2,1], 'Em')], medium: [ev(1,[6,5,4],'Em')], easy: [ev(1,[6],'Em')] }
    } as unknown as Chart;
    expect(chordShapes(chart, 'easy').get('Em')).toEqual([0, null, null, null, null, null]);
    expect(chordShapes(chart, 'medium').get('Em')).toEqual([0, 0, 0, null, null, null]);
  });

  it('меню замечает новую папку и повторный импорт', () => {
    const a = [{ slug: 'a', title: 'A', bpm: 90, imported: true, chartMtime: 5 }];
    expect(listSignature(a)).not.toBe(listSignature([...a, { slug: 'b', title: 'B', bpm: 90, imported: false }]));
    expect(listSignature(a)).not.toBe(listSignature([{ ...a[0], chartMtime: 6 }]));
  });
});
