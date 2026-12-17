import { appendFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Chart, LEVELS } from '../../src/game/chart';
import { audioFiles, scaleEvents, SPEEDS } from '../../src/ui/songs/song-data';
import { decodeMono, durationOf } from '../../tools/import/audio.mjs';
import { bundled } from '../lib/setlist';
import { playChords } from '../lib/play-chords';

const root = resolve(import.meta.dirname, '../..');
const hasFFmpeg = ['ffmpeg', 'ffprobe'].every(bin => spawnSync(bin, ['-version']).status === 0);
for (const slug of bundled) {
  describe.runIf(hasFFmpeg)('Гитарные подсказки · ' + slug, () => {
    const chart: Chart = JSON.parse(readFileSync(join(root, 'songs', slug, 'chart.json'), 'utf8'));
    it('длины гитары и минуса совпадают на каждой скорости', () => {
      for (const speed of SPEEDS) {
        const files = new Set<string>();
        for (const level of LEVELS) {
          const { guitar, backing } = audioFiles(chart, slug, speed, level);
          files.add(guitar!);
          files.add(backing!);
        }
        expect(files.size).toBe(4);
        const durations = [...files].map(file => durationOf(join(root, file)));
        for (const duration of durations) {
          expect(Math.abs(duration - chart.duration! * 100 / speed)).toBeLessThan(.035);
        }
        expect(Math.max(...durations) - Math.min(...durations)).toBeLessThan(.035);
      }
    });
    // В этих двух песнях растяжение готового звука искажало аккорды,
    // хотя длительности файлов совпадали с разметкой до миллисекунды.
    const speeds = ['punch-the-clock', 'paper-stars'].includes(slug) ? SPEEDS : [100] as const;
    const cases = speeds.flatMap(speed => LEVELS.map(level => ({ level, speed })));
    it.each(cases)('$level · $speed% — запись из игры через детектор и судью при 48 кГц', ({ level, speed }) => {
      const path = audioFiles(chart, slug, speed, level).guitar!;
      const audio = decodeMono(join(root, path), 48000);
      const events = scaleEvents(chart.levels[level], speed);
      const run = playChords(audio, 48000, events, { level });
      const stats = run.keeper.stats();
      if (process.env.AH_DETECTOR_LOG) {
        appendFileSync(process.env.AH_DETECTOR_LOG, JSON.stringify({ slug, level, speed, ...stats }) + '\n');
      }
      expect(stats.judged).toBe(events.length);
      expect(stats.hits / events.length).toBeGreaterThanOrEqual(.98);
      expect(stats.meanAbsMs).toBeLessThan(10);
    }, 90_000);
  });
}
