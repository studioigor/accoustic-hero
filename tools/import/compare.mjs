// Сверка двух списков нот (чистая часть): MIDI против Basic Pitch, чарт против правды в тестах.
import { noteName } from './clean.mjs';

/**
 * Пары «одна и та же нота»: та же высота, начало не дальше tol секунд. Каждая нота — максимум в одной паре,
 * ближние по времени пары выбираются первыми. Возвращает { pairs:[[i,j]], onlyA:[i], onlyB:[j] }.
 */
export function matchNotes(a, b, tol = 0.05) {
  const byPitch = new Map();
  b.forEach((n, j) => { if (!byPitch.has(n.midi)) byPitch.set(n.midi, []); byPitch.get(n.midi).push(j); });
  const cand = [];
  a.forEach((n, i) => { for (const j of byPitch.get(n.midi) ?? []) { const d = Math.abs(b[j].t - n.t); if (d <= tol) cand.push([d, i, j]); } });
  cand.sort((x, y) => x[0] - y[0]);
  const usedA = new Set(), usedB = new Set(), pairs = [];
  for (const [, i, j] of cand) { if (usedA.has(i) || usedB.has(j)) continue; usedA.add(i); usedB.add(j); pairs.push([i, j]); }
  pairs.sort((x, y) => x[0] - y[0]);
  return { pairs, onlyA: a.map((_, i) => i).filter((i) => !usedA.has(i)), onlyB: b.map((_, j) => j).filter((j) => !usedB.has(j)) };
}

/** Полнота, точность и F-мера: ref — как должно быть, est — что получилось. */
export function scoreNotes(ref, est, tol = 0.05) {
  const m = matchNotes(ref, est, tol);
  const recall = ref.length ? m.pairs.length / ref.length : 1, precision = est.length ? m.pairs.length / est.length : 1;
  const errs = m.pairs.map(([i, j]) => est[j].t - ref[i].t);
  const meanAbs = errs.length ? errs.reduce((s, v) => s + Math.abs(v), 0) / errs.length : 0;
  const sorted = [...errs].sort((x, y) => x - y);
  return { ref: ref.length, est: est.length, matched: m.pairs.length, recall, precision, f1: recall + precision ? 2 * recall * precision / (recall + precision) : 0, meanAbsMs: meanAbs * 1000, medianMs: (sorted[sorted.length >> 1] ?? 0) * 1000, match: m };
}

/**
 * Общий сдвиг списка a относительно b (сек, прибавить к временам a): по парам одинаковой высоты.
 * Сначала грубо — самая частая разница времён (корзины по 10 мс), потом точно — медиана вокруг неё.
 */
export function estimatePairShift(a, b, maxShift = 0.5) {
  const byPitch = new Map();
  b.forEach((n) => { if (!byPitch.has(n.midi)) byPitch.set(n.midi, []); byPitch.get(n.midi).push(n.t); });
  const diffs = [];
  for (const n of a) for (const t of byPitch.get(n.midi) ?? []) { const d = t - n.t; if (Math.abs(d) <= maxShift) diffs.push(d); }
  if (diffs.length < 8) return { shift: 0, support: 0 };
  const bin = 0.01, hist = new Map();
  for (const d of diffs) { const k = Math.round(d / bin); hist.set(k, (hist.get(k) ?? 0) + 1); }
  let bestK = 0, bestV = -1;
  for (const [k, v] of hist) { const s = v + 0.5 * ((hist.get(k - 1) ?? 0) + (hist.get(k + 1) ?? 0)); if (s > bestV || (s === bestV && Math.abs(k) < Math.abs(bestK))) { bestV = s; bestK = k; } }
  const near = diffs.filter((d) => Math.abs(d - bestK * bin) <= 0.03).sort((x, y) => x - y);
  return { shift: near[near.length >> 1], support: near.length / a.length };
}

/**
 * Сверка MIDI с тем, что слышит Basic Pitch. Обе стороны — уже в диапазоне гитары.
 * Возвращает { shift, matched, onlyMidi, onlyAudio, octave, doubts:[{t,text,kind}] } — времена в шкале записи.
 */
export function compareSources(midi, heard, opts = {}) {
  const tol = opts.tol ?? 0.07, maxShift = opts.maxShift ?? 0.5;
  const est = estimatePairShift(midi, heard, maxShift);
  const shift = est.support >= 0.3 ? est.shift : 0;
  const moved = midi.map((n) => ({ ...n, t: n.t + shift }));
  const m = matchNotes(moved, heard, tol);
  const doubts = [], octave = [];
  const freeAudio = new Set(m.onlyB);
  const onlyMidi = [];
  for (const i of m.onlyA) {
    const n = moved[i];
    // та же нота, но на октаву выше или ниже — октавная ошибка одного из источников
    let oct = -1;
    for (const j of freeAudio) if (Math.abs(heard[j].t - n.t) <= tol && Math.abs(heard[j].midi - n.midi) === 12) { oct = j; break; }
    if (oct >= 0) {
      freeAudio.delete(oct);
      octave.push({ midi: n, heard: heard[oct] });
      doubts.push({ t: n.t, kind: 'octave', text: `октава: в MIDI ${noteName(n.midi)}, в записи слышно ${noteName(heard[oct].midi)}` });
    } else {
      onlyMidi.push(n);
      doubts.push({ t: n.t, kind: 'only-midi', text: `в MIDI есть ${noteName(n.midi)}, в записи не слышно` });
    }
  }
  const onlyAudio = [...freeAudio].sort((x, y) => x - y).map((j) => heard[j]);
  for (const n of onlyAudio) doubts.push({ t: n.t, kind: 'only-audio', text: `в записи слышно ${noteName(n.midi)}, в MIDI её нет` });
  doubts.sort((x, y) => x.t - y.t);
  return { shift, support: est.support, matched: m.pairs.length, onlyMidi, onlyAudio, octave, doubts };
}
