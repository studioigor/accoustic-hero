// Имена аккордов для событий чарта («G», «Em», «Bm7», «A5») — только для картинки, игра по имени не судит.
const PC = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// порядок важен: сначала простые
const TEMPLATES = [
  ['', [0, 4, 7]], ['m', [0, 3, 7]], ['5', [0, 7]],
  ['7', [0, 4, 7, 10]], ['maj7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]],
  ['sus2', [0, 2, 7]], ['sus4', [0, 5, 7]], ['add9', [0, 2, 4, 7]], ['dim', [0, 3, 6]], ['m7b5', [0, 3, 6, 10]],
];

/** Имя аккорда по набору нот (MIDI) или null. Нужны минимум две разные ноты; при равных — тот, чья тоника в басу. */
export function chordName(midis) {
  const pcs = [...new Set(midis.map((m) => ((m % 12) + 12) % 12))].sort((a, b) => a - b);
  if (pcs.length < 2) return null;
  const bass = ((Math.min(...midis) % 12) + 12) % 12;
  let best = null;
  for (let root = 0; root < 12; root++) {
    for (let ti = 0; ti < TEMPLATES.length; ti++) {
      const [suffix, iv] = TEMPLATES[ti];
      if (iv.length !== pcs.length) continue;
      if (!iv.every((x) => pcs.includes((root + x) % 12))) continue;
      const score = (root === bass ? 0 : 10) + ti;
      if (!best || score < best.score) best = { score, name: PC[root] + suffix, root };
    }
  }
  return best ? { name: best.name, root: best.root } : null;
}

/**
 * Имена для цепочки событий. Удар вверх задевает только тонкие струны и сам по себе может «читаться» иначе
 * (верх Bm7 — это D6), поэтому если ноты события — часть недавнего названного аккорда, имя наследуется.
 * events: [{t, notes:[{midi}]}]. Возвращает массив { name, root } | null.
 */
export function nameEvents(events, holdSec = 2.5) {
  const out = [];
  let last = null; // { t, pcs:Set, name, root }
  for (const ev of events) {
    const midis = ev.notes.map((n) => n.midi);
    if (midis.length < 2) { out.push(null); continue; }
    const pcs = new Set(midis.map((m) => m % 12));
    if (last && ev.t - last.t <= holdSec && [...pcs].every((x) => last.pcs.has(x)) && pcs.size <= last.pcs.size) {
      out.push({ name: last.name, root: last.root });
      last = { ...last, t: ev.t };
      continue;
    }
    const c = chordName(midis);
    out.push(c);
    if (c && midis.length >= 3) last = { t: ev.t, pcs, name: c.name, root: c.root };
  }
  return out;
}
