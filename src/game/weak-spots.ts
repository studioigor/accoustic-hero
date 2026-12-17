// Анализируем проблемные места по решениям судьи для экрана результатов.
// Песня режется на куски по 4 такта (по темпу из chart.json), у каждого куска — сколько событий
// засчитано. Плюс где именно сыпется: струна (одиночные ноты), аккорд (по имени), «рано/поздно», «не та нота».
// Совет — одна-две строки простыми словами: что сделать, чтобы стало лучше.
import type { ChartEvent } from './chart';
import type { Judgment } from './judge';

export interface Section {
  /** начало и конец куска, сек песенного времени (на выбранной скорости) */
  start: number;
  end: number;
  total: number;
  hits: number;
  /** доля засчитанных, 0…1 (у пустого куска — 1) */
  acc: number;
}

export interface WeakSpot {
  kind: 'section' | 'string' | 'chord' | 'timing' | 'wrong';
  /** простыми словами, для экрана */
  text: string;
  /** насколько плохо, 0…1 — для сортировки и яркости плашки */
  severity: number;
  /** для kind=section — откуда начать повтор */
  start?: number;
  end?: number;
}

export interface WeakReport {
  sections: Section[];
  spots: WeakSpot[];
  /** одна строка-совет под результатом */
  advice: string;
}

const times = (n: number) => (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'раза' : 'раз');
const head = (t: string) => t.slice(0, t.lastIndexOf(': '));
const STRING_NAME = ['', 'e (1-я)', 'B (2-я)', 'G (3-я)', 'D (4-я)', 'A (5-я)', 'E (6-я)'];
const mmss = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;

export interface WeakOptions {
  bpm?: number | null;
  /** тактов в куске (по умолчанию 4) */
  bars?: number;
  /** длина песни, сек — чтобы последний кусок закончился на ней */
  end?: number;
  /** поправка калибровки уже есть? Если нет и тайминг уехал — совет «пройди калибровку» */
  calibrated?: boolean;
}

export function weakSpots(events: ChartEvent[], judgments: Judgment[], opt: WeakOptions = {}): WeakReport {
  const byIndex = new Map(judgments.map((j) => [j.index, j]));
  const bpm = opt.bpm && opt.bpm > 30 ? opt.bpm : 100;
  const len = Math.max(4, (60 / bpm) * 4 * (opt.bars ?? 4));
  const first = events[0]?.t ?? 0;
  const last = events.length ? events[events.length - 1].t + 0.01 : 0;
  const end = Math.max(last, opt.end ?? last);
  // куски считаем от первой ноты: вступление без гитары — не кусок
  const sections: Section[] = [];
  for (let s = first; s < last; s += len) sections.push({ start: s, end: Math.min(end, s + len), total: 0, hits: 0, acc: 1 });
  events.forEach((ev, i) => {
    const j = byIndex.get(i);
    if (!j) return; // не оценено (вышли из песни раньше)
    const k = Math.min(sections.length - 1, Math.max(0, Math.floor((ev.t - first + 1e-6) / len)));
    sections[k].total++;
    if (j.hit) sections[k].hits++;
  });
  for (const s of sections) s.acc = s.total ? s.hits / s.total : 1;

  const spots: WeakSpot[] = [];
  const judged = judgments.length;
  if (!judged) return { sections, spots, advice: 'Песня не сыграна — оценивать нечего.' };
  const accAll = judgments.filter((j) => j.hit).length / judged;

  // куски, где заметно хуже среднего
  for (const s of sections) {
    if (s.total < 3) continue;
    const miss = s.total - s.hits;
    if (s.acc < Math.min(0.85, accAll - 0.08) && miss >= 2) {
      spots.push({ kind: 'section', start: s.start, end: s.end, severity: (1 - s.acc) * Math.min(1, s.total / 6),
        text: `${mmss(s.start)}–${mmss(s.end)}: ${s.hits} из ${s.total}` });
    }
  }

  // струны — по одиночным нотам
  const perString = new Map<number, { t: number; h: number }>();
  const perChord = new Map<string, { t: number; h: number }>();
  for (const j of judgments) {
    const ev = j.event;
    if (ev.notes.length === 1 && !ev.name) {
      const st = ev.notes[0].string, r = perString.get(st) ?? { t: 0, h: 0 };
      r.t++; if (j.hit) r.h++; perString.set(st, r);
    } else if (ev.name) {
      const r = perChord.get(ev.name) ?? { t: 0, h: 0 };
      r.t++; if (j.hit) r.h++; perChord.set(ev.name, r);
    }
  }
  for (const [st, r] of perString) {
    const a = r.h / r.t;
    if (r.t >= 4 && a < Math.min(0.8, accAll - 0.1)) spots.push({ kind: 'string', severity: (1 - a) * 0.9, text: `струна ${STRING_NAME[st]}: ${r.h} из ${r.t}` });
  }
  for (const [name, r] of perChord) {
    const a = r.h / r.t;
    if (r.t >= 3 && a < Math.min(0.8, accAll - 0.1)) spots.push({ kind: 'chord', severity: (1 - a) * 0.95, text: `аккорд ${name}: ${r.h} из ${r.t}` });
  }

  // тайминг: среднее со знаком по попаданиям
  const d = judgments.filter((j) => j.hit && j.deltaMs != null).map((j) => j.deltaMs!);
  const mean = d.length ? d.reduce((a, b) => a + b, 0) / d.length : 0;
  const late = judgments.filter((j) => !j.hit && j.deltaMs != null && Math.abs(j.deltaMs) > 0).length;
  if (d.length >= 8 && Math.abs(mean) > 25) {
    spots.push({ kind: 'timing', severity: Math.min(1, Math.abs(mean) / 80), text: `в среднем ${mean > 0 ? 'позже' : 'раньше'} на ${Math.round(Math.abs(mean))} мс` });
  }
  const wrong = judgments.filter((j) => j.grade === 'wrong').length;
  if (wrong >= 3 && wrong / judged > 0.06) spots.push({ kind: 'wrong', severity: Math.min(0.8, (wrong / judged) * 3), text: `не та нота: ${wrong} ${times(wrong)}` });

  spots.sort((a, b) => b.severity - a.severity);

  let advice: string;
  const timing = spots.find((s) => s.kind === 'timing');
  if (timing && !opt.calibrated) advice = `Ноты приходят ${mean > 0 ? 'позже' : 'раньше'} на ${Math.round(Math.abs(mean))} мс — проверь калибровку микрофона.`;
  else if (timing) advice = `Играешь ${mean > 0 ? 'позже' : 'раньше'} на ${Math.round(Math.abs(mean))} мс — попробуй сыграть под минусовку чуть ${mean > 0 ? 'раньше' : 'позже'}.`;
  else if (accAll === 1) advice = 'Все ноты на месте! Попробуй уровень выше.';
  else if (accAll >= 0.95) advice = 'Почти без ошибок. Пора на уровень выше или на полную скорость.';
  else if (spots[0]?.kind === 'section') advice = `Повтори фрагмент ${head(spots[0].text)}. В нём больше всего пропущенных нот.`;
  else if (spots[0]?.kind === 'chord') advice = `Разбери ${head(spots[0].text)}. Проверь каждую струну по отдельности.`;
  else if (spots[0]?.kind === 'string') advice = `Чаще всего мимо на струне ${head(spots[0].text).replace('струна ', '')}.`;
  else if (spots[0]?.kind === 'wrong') advice = 'Часто звучит не та нота — смотри на номер лада, а не на соседнюю струну.';
  else if (late > judged * 0.2) advice = 'Много нот мимо окна — включи 75%, партия та же, только медленнее.';
  else advice = accAll >= 0.8 ? 'Хорошо идёт. Ещё пара прогонов — и чисто.' : 'Сложно? Включи 75% или уровень попроще — ноты те же, их просто меньше.';
  return { sections, spots: spots.slice(0, 4), advice };
}
