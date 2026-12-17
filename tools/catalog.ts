import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { validateChart, type Chart } from '../src/game/chart.ts';
import type { SongEntry } from '../src/ui/songs/song-data.ts';

export interface CatalogEntry extends SongEntry {
  files: string[];
  track?: number;
}

const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function readMetadata(file: string) {
  const meta = readJson(file);
  if (typeof meta?.title !== 'string' || !meta.title.trim() || !(Number(meta.bpm) > 0)) {
    throw new Error('Нужны название title и положительный темп bpm');
  }
  return meta;
}

/** Только игровые файлы. Исходные записи и отчёт об импорте остаются локально. */
export function catalog(root: string, production = false): CatalogEntry[] {
  const songs: CatalogEntry[] = [];
  for (const folder of readdirSync(root, { withFileTypes: true })) {
    const slug = folder.name;
    if (!folder.isDirectory() || /^[._]/.test(slug)) continue;
    const dir = join(root, slug);
    const songFile = join(dir, 'song.json');
    const chartFile = join(dir, 'chart.json');
    const imported = existsSync(chartFile);
    if (!existsSync(songFile) || (production && !imported)) continue;
    let meta;
    try {
      meta = readMetadata(songFile);
    } catch (error) {
      // При редактировании одной песни остальные остаются доступны в меню.
      if (!production) continue;
      throw new Error(`${slug}/song.json — ${error instanceof Error ? error.message : error}`, { cause: error });
    }
    const files = ['cover.jpg', 'lyrics.lrc'].filter(name => existsSync(join(dir, name)));
    if (imported) files.push('chart.json');
    if (production) {
      const chart: Chart = readJson(chartFile);
      const problems = validateChart(chart);
      if (problems.length) throw new Error(`${slug}/chart.json — ${problems[0]}`);
      for (const part of ['backing', 'guitar', 'backing75', 'guitar75', 'backing50', 'guitar50']) {
        if (!chart.audio[part]) throw new Error(`${slug} — отсутствует аудиодорожка ${part}`);
      }
      for (const [part, name] of Object.entries(chart.audio)) {
        if (!/^(?:guitar|backing)(?:Easy|Medium)?(?:50|75)?$/.test(part)) continue;
        if (!/^[^/\\]+\.ogg$/i.test(name) || !existsSync(join(dir, name))) {
          throw new Error(`${slug} — нужен файл ${name} в папке песни (audio.${part})`);
        }
        if (!files.includes(name)) files.push(name);
      }
      for (const name of files) {
        const file = lstatSync(join(dir, name), { throwIfNoEntry: false });
        if (!file?.isFile() || !file.size) throw new Error(`${slug} — проверь файл ${name}`);
      }
    }
    songs.push({
      slug, imported, files,
      title: meta.title,
      bpm: Number(meta.bpm),
      genre: typeof meta.genre === 'string' ? meta.genre.trim() : undefined,
      track: typeof meta.track === 'number' ? meta.track : undefined,
      chartMtime: imported ? Math.round(statSync(chartFile).mtimeMs) : 0,
    });
  }
  if (production && !songs.length) throw new Error('Нет готовых песен в songs/');
  return songs.sort((a, b) => (a.track ?? Infinity) - (b.track ?? Infinity) || a.title.localeCompare(b.title));
}
