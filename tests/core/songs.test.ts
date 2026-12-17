import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Chart, LEVELS } from '../../src/game/chart';
import { parseLrc } from '../../src/ui/songs/lyrics';
import { audioFiles, scaleEvents, songFile, SPEEDS } from '../../src/ui/songs/song-data';
import { catalog } from '../../tools/catalog';
import { checkOnlyRemoval } from '../../tools/import/levels.mjs';
import { bundled, instrumentals } from '../lib/setlist';

const root = resolve(import.meta.dirname, '../../songs');
const songs = catalog(root, true);

describe('Библиотека песен', () => {
  it('в разработке и в сборке одинаковый порядок, обложки и тексты', () => {
    expect(bundled).toHaveLength(12);
    expect(new Set(bundled).size).toBe(12);
    for (const list of [songs, catalog(root)]) {
      const entries = list.filter(s => bundled.includes(s.slug));
      expect(entries.map(s => s.slug)).toEqual(bundled);
      entries.forEach((s, i) => {
        expect(s.imported).toBe(true);
        expect(s.track).toBe(i + 1);
        expect(s.files).toContain('cover.jpg');
        expect(s.files.includes('lyrics.lrc')).toBe(!instrumentals.has(s.slug));
        expect(s).not.toHaveProperty('breakdown');
      });
    }
    expect(existsSync(join(root, '../breakdown.html'))).toBe(false);
    expect(existsSync(join(root, '../src/breakdown'))).toBe(false);
  });

  it('пути относительно страницы работают в подпапке и с пробелами', () => {
    const url = new URL(songFile('demo 1', 'cover.jpg'), 'https://example.org/game/');
    expect(url.pathname).toBe('/game/songs/demo%201/cover.jpg');
  });

  it.each(songs)('$slug — на всех уровнях и скоростях есть ноты и оба аудиофайла', ({ slug, title, bpm, files }) => {
    const chart: Chart = JSON.parse(readFileSync(join(root, slug, 'chart.json'), 'utf8'));
    expect(chart.title).toBe(title);
    expect(chart.bpm).toBe(bpm);
    expect(checkOnlyRemoval(chart.levels)).toEqual([]);
    const audio = new Set<string>();
    for (const level of LEVELS) {
      expect(chart.levels[level].length).toBeGreaterThan(0);
      for (const speed of SPEEDS) {
        const media = audioFiles(chart, slug, speed, level);
        expect(media.missing).toBe(false);
        for (const file of [media.guitar, media.backing]) {
          expect(files.map(name => songFile(slug, name))).toContain(file);
          audio.add(file!);
        }
      }
    }
    if (bundled.includes(slug)) expect(audio.size).toBe(12);
    expect(files).not.toContain('preview.ogg');
    expect(files.filter(name => name.endsWith('.ogg')).map(name => songFile(slug, name)).sort()).toEqual([...audio].sort());
    expect(files.every(file => /^(?:chart\.json|cover\.jpg|lyrics\.lrc|(?!studio-)[^/]+\.ogg)$/.test(file))).toBe(true);
  });

  for (const slug of bundled) {
    const chart: Chart = JSON.parse(readFileSync(join(root, slug, 'chart.json'), 'utf8'));
    const cases = LEVELS.flatMap(level => SPEEDS.map(speed => ({ level, speed })));
    it.each(cases)(slug + ' · $level · $speed % — точная пара дорожек и шкала времени', ({ level, speed }) => {
      const part = level === 'hard' ? '' : '-' + level;
      const suffix = speed === 100 ? '' : '-' + speed;
      expect(audioFiles(chart, slug, speed, level)).toEqual({
        backing: songFile(slug, `backing${suffix}.ogg`),
        guitar: songFile(slug, `guitar${part}${suffix}.ogg`),
        missing: false,
      });
      const source = chart.levels[level];
      const scaled = scaleEvents(source, speed);
      expect(scaled.length).toBeGreaterThan(0);
      expect(scaled).toHaveLength(source.length);
      expect(scaled.every(({ t, dur }, i) =>
        Math.abs(t * speed / 100 - source[i].t) < 1e-9 &&
        Math.abs(dur * speed / 100 - source[i].dur) < 1e-9 &&
        t + dur <= chart.duration! * 100 / speed + 1e-9
      )).toBe(true);
    });
  }

  it.each(bundled.filter(s => !instrumentals.has(s)))('%s — текст попадает в границы песни', slug => {
    const lines = parseLrc(readFileSync(join(root, slug, 'lyrics.lrc'), 'utf8'));
    const chart: Chart = JSON.parse(readFileSync(join(root, slug, 'chart.json'), 'utf8'));
    expect(lines.filter(line => line.text).length).toBeGreaterThan(5);
    expect(lines.at(-1)!.t).toBeLessThanOrEqual(chart.duration!);
    expect(lines.every((l, i) => !i || l.t > lines[i-1].t)).toBe(true);
  });
});
