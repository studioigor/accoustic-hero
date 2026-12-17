// Шаг 5 импорта: раскладка нот по струнам и ладам динамическим программированием (чистая часть, без диска).
//
// Состояние — «где стоит рука»: лад указательного пальца p (рука накрывает лады p…p+3) плюс выбранная аппликатура события.
// Цена события: чем выше позиция, тем дороже (lowPos за лад), каждая прижатая нота чуть дороже открытой (press),
// растяжка на четвёртый лад сверх позиции — штраф. Открытые струны «бесплатны»: руку не держат и позицию не задают.
// Цена перехода: на сколько ладов сдвинулась рука (move за лад); если между событиями пауза — сдвиг дешевле.
// Поиск лучшей цепочки — обычный Витерби по событиям.

export const STANDARD_TUNING = [40, 45, 50, 55, 59, 64];

export const LAYOUT_DEFAULTS = {
  tuning: STANDARD_TUNING,
  maxFret: 12,
  /** Сколько ладов накрывает рука (растяжка): 4 → самый низкий и самый высокий прижатые лады отличаются не больше чем на 3. */
  maxStretch: 4,
  move: 1,       // цена сдвига руки на лад
  lowPos: 0.3,   // цена за каждый лад позиции выше первой
  press: 0.05,   // цена прижатой ноты (открытая — 0)
  highFret: 0.02, // совсем чуть-чуть: при прочих равных — ниже по грифу
  skip: 0.8,      // цена пропущенной струны внутри аккорда (её пришлось бы глушить)
  maxCands: 24,
};

const openOf = (tuning, string) => tuning[6 - string];

/** Все аппликатуры набора нот: одна нота на струну, лады 0…maxFret, прижатые — в пределах растяжки. */
export function fingerings(midis, opts = {}) {
  const o = { ...LAYOUT_DEFAULTS, ...opts };
  const sorted = [...midis].sort((a, b) => a - b);
  const out = [];
  const used = new Set();
  const pick = [];
  const rec = (i, lo, hi) => {
    if (i === sorted.length) { out.push(pick.map((x) => ({ ...x }))); return; }
    for (let s = 6; s >= 1; s--) {
      if (used.has(s)) continue;
      const fret = sorted[i] - openOf(o.tuning, s);
      if (fret < 0 || fret > o.maxFret) continue;
      const lo2 = fret > 0 ? Math.min(lo, fret) : lo, hi2 = fret > 0 ? Math.max(hi, fret) : hi;
      if (hi2 - lo2 > o.maxStretch - 1) continue;
      used.add(s); pick.push({ string: s, fret, midi: sorted[i] });
      rec(i + 1, lo2, hi2);
      pick.pop(); used.delete(s);
    }
  };
  rec(0, Infinity, -Infinity);
  return out;
}

/** Цена аппликатуры самой по себе (без позиции руки). */
function shapeCost(shape, o) {
  let c = 0;
  const fretted = shape.filter((n) => n.fret > 0);
  for (const n of fretted) c += o.press + o.highFret * n.fret;
  // пальцев четыре: пять и больше прижатых нот берутся только с баррэ (несколько нот на самом низком ладу)
  if (fretted.length > 4) {
    const lo = Math.min(...fretted.map((n) => n.fret));
    const onLo = fretted.filter((n) => n.fret === lo).length;
    if (fretted.length - onLo + 1 > 4) c += 5;
  }
  // струны внутри аккорда без пропусков удобнее (удар боя идёт подряд)
  const strings = shape.map((n) => n.string).sort((a, b) => a - b);
  if (strings.length > 1) c += o.skip * (strings[strings.length - 1] - strings[0] + 1 - strings.length);
  return c;
}

/** Какие позиции руки годятся для аппликатуры: [от, до]; null — рука свободна (все струны открытые). */
function handRange(shape, o) {
  const fr = shape.filter((n) => n.fret > 0).map((n) => n.fret);
  if (!fr.length) return null;
  const lo = Math.min(...fr), hi = Math.max(...fr);
  return [Math.max(1, hi - (o.maxStretch - 1)), lo];
}

/**
 * Раскладка цепочки событий. events: [{ t, midis:number[] }].
 * Возвращает по событию: { notes:[{string,fret,midi}] (от толстой струны к тонкой), pos (позиция руки), dropped:number[] }.
 * dropped — ноты, которые не уложились на гриф вместе с остальными (их пришлось убрать).
 */
export function layoutEvents(events, opts = {}) {
  const o = { ...LAYOUT_DEFAULTS, ...opts };
  const maxPos = Math.max(1, o.maxFret - (o.maxStretch - 1));
  // 1) кандидаты для каждого события
  const cands = events.map((ev) => {
    let midis = [...new Set(ev.midis)].sort((a, b) => a - b);
    const dropped = [];
    let shapes = fingerings(midis, o);
    // не легло целиком — убираем по одной ноте (сначала из середины: бас и верх узнаваемее), пока не ляжет
    while (!shapes.length && midis.length > 1) {
      let best = null;
      const order = midis.map((m, i) => i).sort((a, b) => Math.abs(b - (midis.length - 1) / 2) - Math.abs(a - (midis.length - 1) / 2)).reverse();
      for (const i of order) {
        const rest = midis.filter((_, k) => k !== i);
        const sh = fingerings(rest, o);
        if (sh.length) { best = { i, sh, rest }; break; }
      }
      if (!best) { dropped.push(midis[Math.floor(midis.length / 2)]); midis = midis.filter((_, k) => k !== Math.floor(midis.length / 2)); continue; }
      dropped.push(midis[best.i]); midis = best.rest; shapes = best.sh;
    }
    const list = shapes.map((shape) => ({ shape, cost: shapeCost(shape, o), range: handRange(shape, o) }))
      .sort((a, b) => a.cost + (a.range ? a.range[0] * o.lowPos : 0) - b.cost - (b.range ? b.range[0] * o.lowPos : 0))
      .slice(0, o.maxCands);
    return { list, dropped };
  });
  // 2) Витерби: состояние = (кандидат, позиция руки)
  let prev = null; // [{cost, pos, cand, back}]
  const layers = [];
  events.forEach((ev, i) => {
    const states = [];
    for (let ci = 0; ci < cands[i].list.length; ci++) {
      const c = cands[i].list[ci];
      const [lo, hi] = c.range ?? [1, maxPos];
      for (let pos = lo; pos <= Math.min(hi, maxPos); pos++) {
        const own = c.cost + (c.range ? o.lowPos * (pos - 1) : 0);
        if (!prev) { states.push({ cost: own, pos, ci, back: -1 }); continue; }
        const gap = ev.t - events[i - 1].t;
        const ease = gap <= 0.4 ? 1 : Math.max(0.3, 0.4 / gap); // есть время — сдвиг дешевле
        let best = Infinity, back = -1;
        for (let k = 0; k < prev.length; k++) {
          const v = prev[k].cost + o.move * ease * Math.abs(pos - prev[k].pos);
          if (v < best) { best = v; back = k; }
        }
        states.push({ cost: best + own, pos, ci, back });
      }
    }
    if (!states.length) states.push({ cost: prev ? Math.min(...prev.map((s) => s.cost)) : 0, pos: 1, ci: -1, back: prev ? prev.indexOf(prev.reduce((a, b) => (a.cost <= b.cost ? a : b))) : -1 });
    layers.push(states);
    prev = states;
  });
  // 3) обратный ход
  const out = new Array(events.length);
  let k = prev ? prev.indexOf(prev.reduce((a, b) => (a.cost <= b.cost ? a : b))) : -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const s = layers[i][k];
    const shape = s.ci >= 0 ? cands[i].list[s.ci].shape : [];
    out[i] = { notes: [...shape].sort((a, b) => b.string - a.string), pos: s.pos, dropped: cands[i].dropped };
    k = s.back;
  }
  return out;
}
