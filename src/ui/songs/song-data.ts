import { LEVELS, validateChart, type Chart, type ChartEvent, type LevelName } from '../../game/chart';
import { parseLrc, type LyricLine } from './lyrics';

export type Speed = 50 | 75 | 100;
export const SPEEDS: Speed[] = [50, 75, 100];

export interface SongEntry {
  slug: string;
  title: string;
  bpm: number | null;
  genre?: string;
  imported: boolean;
  /** когда chart.json менялся последний раз — чтобы меню заметило повторный импорт */
  chartMtime?: number;
  files?: string[];
}

export interface LevelStats {
  events: number;
  notes: number;
  /** событий в секунду в среднем — от первой ноты до последней */
  perSec: number;
  /** максимум событий в любом окне в одну секунду */
  maxPerSec: number;
}

export interface Song extends SongEntry {
  chart: Chart | null;
  lyrics: LyricLine[];
  /** почему песню нельзя играть (битый чарт) — простыми словами */
  problem?: string;
  duration: number;
  stats: Record<LevelName, LevelStats> | null;
}

export function levelStats(ev: ChartEvent[]): LevelStats {
  const notes = ev.reduce((a, e) => a + e.notes.length, 0);
  if (!ev.length) return { events: 0, notes: 0, perSec: 0, maxPerSec: 0 };
  const span = Math.max(1, ev[ev.length - 1].t - ev[0].t);
  let max = 0;
  for (let i = 0, j = 0; i < ev.length; i++) {
    while (ev[i].t - ev[j].t >= 1) j++;
    max = Math.max(max, i - j + 1);
  }
  return { events: ev.length, notes, perSec: ev.length / span, maxPerSec: max };
}

/** Относительно index.html, в том числе при публикации в подпапке GitHub Pages. */
export function songFile(slug: string, filename: string): string {
  return `./songs/${encodeURIComponent(slug)}/${filename.split('/').map(encodeURIComponent).join('/')}`;
}

export async function fetchSongList(): Promise<SongEntry[]> {
  const res = await fetch('./songs/index.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('нет списка песен');
  const data = (await res.json()) as { songs: SongEntry[] };
  return data.songs.filter((s) => !s.slug.startsWith('_') && !s.slug.startsWith('.'));
}

export async function loadSong(e: SongEntry): Promise<Song> {
  const base: Song = { ...e, chart: null, lyrics: [], duration: 0, stats: null, problem: undefined };
  if (!e.imported) return base;
  try {
    const res = await fetch(`${songFile(e.slug, 'chart.json')}?m=${e.chartMtime ?? 0}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const chart = (await res.json()) as Chart;
    const errors = validateChart(chart);
    if (errors.length) return { ...base, problem: `chart.json с ошибками: ${errors.slice(0, 2).join('; ')}` };
    if (e.files?.includes('lyrics.lrc')) {
      try {
        const lyrics = await fetch(songFile(e.slug, 'lyrics.lrc'));
        if (lyrics.ok) base.lyrics = parseLrc(await lyrics.text());
      } catch { /* без текста песня по-прежнему доступна */ }
    }
    const last = chart.levels.hard[chart.levels.hard.length - 1];
    const duration = typeof chart.duration === 'number' && chart.duration > 0 ? chart.duration : last ? last.t + last.dur + 2 : 0;
    const stats = Object.fromEntries(LEVELS.map((l) => [l, levelStats(chart.levels[l])])) as Record<LevelName, LevelStats>;
    return { ...base, title: chart.title || e.title, bpm: chart.bpm ?? e.bpm, chart, duration, stats };
  } catch (err) {
    return { ...base, problem: `chart.json не читается: ${(err as Error).message}` };
  }
}

/** Что изменилось бы в меню — подпись списка: появилась папка, песня импортирована, чарт пересобран. */
export const listSignature = (list: SongEntry[]) => JSON.stringify(list.map((s) => [
  s.slug, s.imported ? s.chartMtime ?? 1 : 0, s.title, s.bpm, s.genre, s.files?.includes('lyrics.lrc'), s.files?.includes('cover.jpg'),
]));

/** События уровня на выбранной скорости: импорт пишет времена для 100 %, замедленное аудио длиннее в 1/k раз. */
export function scaleEvents(ev: ChartEvent[], speed: Speed): ChartEvent[] {
  if (speed === 100) return ev;
  const k = 100 / speed;
  return ev.map((e) => ({ ...e, t: e.t * k, dur: e.dur * k }));
}

/** Если для уровня нет отдельной партии, берём полную гитару на той же скорости. */
export function audioFiles(chart: Chart, slug: string, speed: Speed, level: LevelName = 'hard'): { backing: string | null; guitar: string | null; missing: boolean } {
  const sfx = speed === 100 ? '' : String(speed);
  const part = level === 'easy' ? 'guitarEasy' : level === 'medium' ? 'guitarMedium' : 'guitar';
  const b = chart.audio[`backing${sfx}`], g = chart.audio[`${part}${sfx}`] || chart.audio[`guitar${sfx}`];
  const url = (f?: string) => (f ? songFile(slug, f) : null);
  return { backing: url(b), guitar: url(g), missing: !b || !g };
}

/** Аппликатуры аккордов этой песни по имени (лады от 6-й струны к 1-й) — самое полное событие с таким именем. */
export function chordShapes(chart: Chart, level: LevelName = 'hard'): Map<string, (number | null)[]> {
  const best = new Map<string, ChartEvent>();
  // Для отдельных партий показываем только нужные струны. У старых песен единая диаграмма.
  const own = level === 'easy' ? chart.audio?.guitarEasy : level === 'medium' && chart.audio?.guitarMedium;
  for (const ev of chart.levels[own ? level : 'hard']) {
    if (!ev.name || (!own && ev.notes.length < 2)) continue;
    const cur = best.get(ev.name);
    if (!cur || ev.notes.length > cur.notes.length) best.set(ev.name, ev);
  }
  const out = new Map<string, (number | null)[]>();
  for (const [name, ev] of best) {
    const shape: (number | null)[] = [null, null, null, null, null, null];
    for (const n of ev.notes) shape[6 - n.string] = n.fret;
    out.set(name, shape);
  }
  return out;
}

export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
