// Формат готовой гитарной партии в chart.json.

export interface ChartNote { string: number; fret: number; midi: number }
export interface ChartEvent {
  t: number;
  dur: number;
  notes: ChartNote[];
  /** Имя аккорда для экрана («G», «Em», «E5»). Необязательно, проверка его не читает. */
  name?: string;
  /** Направление удара боя — только для картинки. Игра его не проверяет. */
  dir?: 'down' | 'up';
}
export type LevelName = 'easy' | 'medium' | 'hard';

/**
 * Сведения об импорте из tools/import-song. На оценку исполнения не влияют.
 * Счёт везде в событиях: событие — одна нота или один удар по аккорду.
 */
export interface ChartImportInfo {
  /** Откуда ноты: guitar.mid, распознавание Basic Pitch или MIDI, сверенный с распознаванием. */
  source: 'midi' | 'basic-pitch' | 'midi+basic-pitch';
  /** Когда импортировано (ISO, UTC). */
  importedAt: string;
  /** Сколько событий на каждом уровне. */
  counts: Record<LevelName, number>;
  /** Событий в секунду — в среднем по тем местам, где гитара играет. */
  notesPerSec: Record<LevelName, number>;
  /** Самое большое число событий в любом окне длиной в секунду. */
  maxPerSec: Record<LevelName, number>;
  /** Сомнительные места: время в секундах и что не так простыми словами. */
  doubts: { t: number; text: string }[];
  /** Сколько нот убрала чистка и почему: ghost, short, quiet, range, dup, poly, overtone, noattack, unheard, unplaced. */
  removed: Record<string, number>;
}

export interface Chart {
  title: string;
  bpm: number;
  offsetMs: number;
  tuning: number[];
  /** Длина записи в секундах на исходной скорости. */
  duration?: number;
  /**
   * Обязательны backing и guitar. Для отдельных партий используются guitarEasy и guitarMedium.
   * Суффиксы 75 и 50 указывают скорость записи в процентах. Время нот задано для 100 %.
   */
  audio: { backing: string; guitar: string; [k: string]: string };
  levels: Record<LevelName, ChartEvent[]>;
  /** Справка импорта. */
  import?: ChartImportInfo;
  [k: string]: unknown;
}

export const LEVELS: LevelName[] = ['easy', 'medium', 'hard'];

/** Проверка чарта: список ошибок простыми словами (пустой — всё хорошо). */
export function validateChart(c: unknown): string[] {
  const e: string[] = [];
  const ch = c as Partial<Chart>;
  if (!ch || typeof ch !== 'object') return ['chart.json — не объект'];
  if (typeof ch.title !== 'string' || !ch.title) e.push('нет title');
  if (typeof ch.bpm !== 'number' || ch.bpm <= 0) e.push('bpm должен быть числом > 0');
  if (typeof ch.offsetMs !== 'number') e.push('нет offsetMs');
  if (!Array.isArray(ch.tuning) || ch.tuning.length !== 6) e.push('tuning — шесть MIDI-номеров от шестой струны к первой');
  if (!ch.audio || typeof ch.audio.backing !== 'string' || typeof ch.audio.guitar !== 'string') e.push('audio.backing и audio.guitar обязательны');
  if (!ch.levels) { e.push('нет levels'); return e; }
  for (const lvl of LEVELS) {
    const list = ch.levels[lvl];
    if (!Array.isArray(list)) { e.push(`levels.${lvl} не массив`); continue; }
    let prev = -Infinity;
    list.forEach((ev, i) => {
      const where = `levels.${lvl}[${i}]`;
      if (typeof ev.t !== 'number' || ev.t < 0) e.push(`${where}: t должно быть >= 0`);
      if (ev.t < prev) e.push(`${where}: события не по порядку времени`);
      prev = ev.t;
      if (typeof ev.dur !== 'number' || ev.dur < 0) e.push(`${where}: dur должно быть >= 0`);
      if (!Array.isArray(ev.notes) || ev.notes.length < 1 || ev.notes.length > 6) e.push(`${where}: от 1 до 6 нот`);
      const strings = new Set<number>();
      for (const n of ev.notes ?? []) {
        if (!(n.string >= 1 && n.string <= 6)) e.push(`${where}: струна ${n.string} вне 1…6`);
        if (strings.has(n.string)) e.push(`${where}: две ноты на струне ${n.string}`);
        strings.add(n.string);
        if (!(n.fret >= 0 && n.fret <= 24)) e.push(`${where}: лад ${n.fret} вне 0…24`);
        if (Array.isArray(ch.tuning) && ch.tuning.length === 6 && ch.tuning[6 - n.string] + n.fret !== n.midi) {
          e.push(`${where}: midi ${n.midi} не совпадает со струной ${n.string} и ладом ${n.fret}`);
        }
      }
    });
  }
  return e;
}
