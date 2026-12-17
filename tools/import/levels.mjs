// Уровни сложности из полного чарта (чистая часть, без диска).
// Правило: упрощение — это только удаление нот. Ничего не добавляется и не сдвигается:
// каждое событие easy есть в medium, каждое событие medium есть в hard (то же t), а его ноты — часть нот того же события.
import { DEFAULT_PARAMS } from './params.mjs';

const TAU = Math.PI * 2;

/**
 * Сетка долей без «сетки из воздуха»: темп — из song.json, а фаза — по самим атакам.
 * Темп чуть уточняется (±1,5 %) по тем же атакам: в song.json он записан человеком с экрана и может быть неточным.
 * Возвращает { period, phase, barPhase, bpm, fit } — fit: доля событий, попавших на сетку восьмых (0…1).
 * events: [{ t, w }] — w: вес события (аккорд и длинная нота весят больше).
 */
export function estimateGrid(events, bpm) {
  if (!events.length) return { period: 60 / bpm, phase: 0, barPhase: 0, bpm, fit: 0 };
  const coherence = (period) => {
    let re = 0, im = 0, sum = 0;
    for (const e of events) { const a = TAU * e.t / period; re += e.w * Math.cos(a); im += e.w * Math.sin(a); sum += e.w; }
    return { r: Math.hypot(re, im) / (sum || 1), angle: Math.atan2(im, re) };
  };
  // 1) темп: вокруг заявленного, по сетке восьмых (на неё ложатся и доли, и «и»)
  let best = { r: -1, bpm, angle: 0 };
  const span = events[events.length - 1].t - events[0].t;
  const steps = span > 20 ? 150 : 0; // на коротком куске темп не уточняем
  for (let k = -steps; k <= steps; k++) {
    const b = bpm * (1 + k * 0.0001);
    const c = coherence(30 / b);
    // заявленный темп чуть предпочтительнее: уходим от него только за заметный выигрыш
    const r = c.r - Math.abs(k) * 0.0002;
    if (r > best.r) best = { r, bpm: b, angle: c.angle };
  }
  const period = 60 / best.bpm, half = period / 2;
  const phase8 = ((best.angle / TAU) * half % half + half) % half;
  // 2) какая из двух восьмых — доля: та, на которой событий (по весу) больше
  const near = (t, ph, per) => { const d = ((t - ph) % per + per) % per; return Math.min(d, per - d); };
  const tol = Math.min(0.06, half * 0.3);
  let wOn = 0, wOff = 0, onGrid = 0;
  for (const e of events) {
    if (near(e.t, phase8, period) <= tol) wOn += e.w;
    else if (near(e.t, phase8 + half, period) <= tol) wOff += e.w;
    if (near(e.t, phase8, half) <= tol) onGrid++;
  }
  const phase = wOn >= wOff ? phase8 : (phase8 + half) % period;
  // 3) какая доля — первая в такте (размер 4/4): та, на которую приходится больше веса
  const bar = period * 4;
  let barPhase = phase, bestW = -1;
  for (let k = 0; k < 4; k++) {
    const ph = phase + k * period;
    let w = 0;
    for (const e of events) if (near(e.t, ph, bar) <= tol) w += e.w;
    if (w > bestW + 1e-9) { bestW = w; barPhase = ph % bar; }
  }
  return { period, phase, barPhase, bpm: best.bpm, fit: onGrid / events.length };
}

/** Место события в такте: { onBeat, beatInBar (0…3), eighth (0…7 или −1, если мимо сетки) }. */
export function gridPosition(t, grid) {
  const half = grid.period / 2, bar = grid.period * 4;
  const tol = Math.min(0.06, half * 0.3);
  const x = (((t - grid.barPhase) % bar) + bar) % bar;
  const k = Math.round(x / half);
  if (Math.abs(x - k * half) > tol) return { onBeat: false, beatInBar: -1, eighth: -1 };
  const eighth = k % 8;
  return { onBeat: eighth % 2 === 0, beatInBar: eighth % 2 === 0 ? eighth / 2 : -1, eighth };
}

/** Вес события для сетки: аккорды и длинные ноты важнее. */
export const eventWeight = (ev) => 1 + 0.5 * Math.min(5, ev.notes.length - 1) + Math.min(1, ev.dur);

/**
 * Пауэр-корд из нот самого аккорда: тоника, квинта и октава. root — класс ноты тоники (0…11) или null (тогда тоника — бас).
 * Возвращает подмножество notes (те же объекты), обычно три ноты.
 * Если тоника, квинта над ней и октава втроём не набираются (удар вверх по тонким струнам: баса нет), добираем до трёх
 * другими тониками и квинтами этого же аккорда — ближайшими по высоте. Три ноты нужны игре: правило «N из M» на двух
 * нотах требует услышать обе, а на трёх прощает одну.
 */
export function powerChord(notes, root = null) {
  if (notes.length <= 2) return notes;
  const byPitch = [...notes].sort((a, b) => a.midi - b.midi);
  const base = (root != null && byPitch.find((n) => n.midi % 12 === root)) || byPitch[0];
  const pc = base.midi % 12;
  const fifths = byPitch.filter((n) => n.midi % 12 === (pc + 7) % 12);
  // квинта: ближайшая над тоникой; если сверху нет — ближайшая снизу
  const fifth = fifths.find((n) => n.midi > base.midi) ?? fifths[fifths.length - 1] ?? null;
  const octave = byPitch.find((n) => n.midi % 12 === pc && n.midi > base.midi) ?? null;
  const keep = new Set([base, fifth, octave].filter(Boolean));
  const spare = byPitch.filter((n) => !keep.has(n) && (n.midi % 12 === pc || n.midi % 12 === (pc + 7) % 12))
    .sort((a, b) => Math.abs(a.midi - base.midi) - Math.abs(b.midi - base.midi));
  while (keep.size < 3 && spare.length) keep.add(spare.shift());
  // совсем нечего оставить, кроме тоники (нет ни квинты, ни октавы) — оставляем тонику и соседнюю по высоте ноту
  if (keep.size === 1) keep.add(byPitch[byPitch.indexOf(base) + 1] ?? byPitch[byPitch.indexOf(base) - 1]);
  return notes.filter((n) => keep.has(n));
}

/** Басовая нота события: тоника аккорда, если она есть среди нот, иначе самая низкая. */
export function bassNote(notes, root = null) {
  const byPitch = [...notes].sort((a, b) => a.midi - b.midi);
  return (root != null && byPitch.find((n) => n.midi % 12 === root)) || byPitch[0];
}

/**
 * Отбор событий с наибольшим суммарным весом, чтобы между соседними было не меньше minGap секунд (и ok(prev, cur) — истина).
 * Обычное динамическое программирование «лучшая цепочка, кончающаяся в i». Возвращает индексы.
 */
export function pickSpaced(events, weights, minGap, ok = null) {
  const n = events.length;
  const best = new Array(n).fill(0), back = new Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (!(weights[i] > 0)) { best[i] = -Infinity; continue; }
    let b = 0, from = -1;
    for (let j = i - 1; j >= 0; j--) {
      if (best[j] === -Infinity) continue;
      if (events[i].t - events[j].t < minGap - 1e-9) continue;
      if (ok && !ok(events[j], events[i])) continue;
      if (best[j] > b) { b = best[j]; from = j; }
    }
    best[i] = b + weights[i]; back[i] = from;
  }
  let k = -1, top = 0;
  for (let i = 0; i < n; i++) if (best[i] > top) { top = best[i]; k = i; }
  const out = [];
  for (; k >= 0; k = back[k]) out.push(k);
  return out.reverse();
}

/**
 * Три уровня из полного чарта. hard: [{ t, dur, notes:[{string,fret,midi}], name?, dir?, root? }] (root — служебное, в чарт не идёт).
 * Возвращает { levels:{hard,medium,easy}, grid }.
 */
export function buildLevels(hard, bpm, params = {}) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const grid = estimateGrid(hard.map((e) => ({ t: e.t, w: eventWeight(e) })), bpm);
  const gridOk = grid.fit >= 0.5;
  const metric = (e) => {
    const g = gridPosition(e.t, grid);
    if (!gridOk) return 1;
    if (g.beatInBar === 0) return 4;
    if (g.beatInBar === 2) return 3;
    if (g.onBeat) return 2;
    return g.eighth >= 0 ? 0.6 : 0.3;
  };
  const strip = (e, notes) => {
    const out = { t: e.t, dur: e.dur, notes: notes.map((n) => ({ string: n.string, fret: n.fret, midi: n.midi })) };
    if (e.name) out.name = e.name;
    if (e.dir) out.dir = e.dir;
    return out;
  };
  // medium: вся мелодия, аккорды — пауэр-кордами, быстрые пассажи прорежены (между событиями не меньше mediumMinGap)
  const mw = hard.map((e) => 10 + metric(e) + 0.2 * Math.min(3, e.notes.length));
  const mediumIdx = pickSpaced(hard, mw, p.mediumMinGap);
  const mediumSrc = mediumIdx.map((i) => hard[i]);
  const medium = mediumSrc.map((e) => strip(e, e.notes.length >= 3 ? powerChord(e.notes, e.root ?? null) : e.notes));
  // easy: только сильные доли, аккорд → басовая нота, не чаще двух в секунду, без быстрых скачков руки
  const ew = mediumSrc.map((e) => {
    const m = metric(e);
    if (gridOk && m < 2) return 0; // не на долю — не берём
    return m + 0.1 * Math.min(3, e.notes.length) + 0.2 * Math.min(1, e.dur);
  });
  const bass = mediumSrc.map((e) => bassNote(e.notes, e.root ?? null));
  const idxOf = new Map(mediumSrc.map((e, i) => [e, i]));
  const jumpOk = (a, b) => {
    const fa = bass[idxOf.get(a)].fret, fb = bass[idxOf.get(b)].fret;
    return fa === 0 || fb === 0 || Math.abs(fa - fb) <= p.easyMaxJump || b.t - a.t >= 1;
  };
  const easyIdx = pickSpaced(mediumSrc, ew, p.easyMinGap, jumpOk);
  const easy = easyIdx.map((i) => strip(mediumSrc[i], [bass[i]]));
  return { levels: { hard: hard.map((e) => strip(e, e.notes)), medium, easy }, grid };
}

/** Проверка правила «только удаление»: список нарушений простыми словами (пустой — всё честно). */
export function checkOnlyRemoval(levels) {
  const errs = [];
  const sub = (small, big, a, b) => {
    const byT = new Map(big.map((e) => [e.t, e]));
    for (const e of small) {
      const src = byT.get(e.t);
      if (!src) { errs.push(`${a}: события t=${e.t} нет в ${b}`); continue; }
      for (const n of e.notes) {
        if (!src.notes.some((m) => m.string === n.string && m.fret === n.fret && m.midi === n.midi)) errs.push(`${a}: t=${e.t} — ноты струна ${n.string} лад ${n.fret} нет в ${b}`);
      }
      if (!e.notes.length) errs.push(`${a}: t=${e.t} — пустое событие`);
      if (e.dur !== src.dur) errs.push(`${a}: t=${e.t} — другая длительность, чем в ${b}`);
    }
  };
  sub(levels.easy, levels.medium, 'easy', 'medium');
  sub(levels.medium, levels.hard, 'medium', 'hard');
  return errs;
}

/** Самое большое число событий в любом окне длиной window секунд. */
export function maxPerWindow(events, window = 1) {
  let best = 0, j = 0;
  for (let i = 0; i < events.length; i++) {
    while (events[i].t - events[j].t >= window - 1e-9) j++;
    best = Math.max(best, i - j + 1);
  }
  return best;
}

/** Сколько секунд в песне гитара «занята»: паузы длиннее maxRest не считаются. */
export function soundingSeconds(events, maxRest = 2) {
  let s = 0;
  for (let i = 0; i < events.length; i++) {
    const next = i + 1 < events.length ? events[i + 1].t - events[i].t : Math.max(events[i].dur, 0.25);
    s += Math.min(next, maxRest);
  }
  return s;
}

/** Цифры по уровням для chart.import и отчёта. */
export function levelStats(levels) {
  const sec = soundingSeconds(levels.hard) || 1;
  const r1 = (x) => Math.round(x * 10) / 10;
  const out = { counts: {}, notesPerSec: {}, maxPerSec: {} };
  for (const k of ['hard', 'medium', 'easy']) {
    out.counts[k] = levels[k].length;
    out.notesPerSec[k] = r1(levels[k].length / sec);
    out.maxPerSec[k] = maxPerWindow(levels[k], 1);
  }
  return out;
}
