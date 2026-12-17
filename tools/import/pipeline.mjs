// Сердце импорта без диска: ноты (MIDI и/или Basic Pitch) + звук гитары → чарт с тремя уровнями и данные для отчёта.
// Диск, ffmpeg и модель — в import-song.mjs; здесь только счёт, чтобы всё это звал vitest.
import { DEFAULT_PARAMS } from './params.mjs';
import { cleanNotes, dropOvertones, groupEvents, noteName } from './clean.mjs';
import { layoutEvents, STANDARD_TUNING } from './fretting.mjs';
import { nameEvents } from './chords.mjs';
import { buildLevels, checkOnlyRemoval, gridPosition, levelStats } from './levels.mjs';
import { estimateShift, onsetEnvelopes, refineTimes } from './onsets.mjs';
import { compareSources } from './compare.mjs';

const r3 = (x) => Math.round(x * 1000) / 1000;
const MAX_DOUBTS_IN_CHART = 60;

/**
 * Направление удара боя — догадка для картинки (игра его не проверяет).
 * 1) если известно, когда началась каждая нота (их слышал Basic Pitch): толстые струны раньше — вниз, тонкие раньше — вверх;
 * 2) иначе по месту в такте: на долю — вниз, на «и» — вверх (так играет почти любой бой восьмыми);
 * 3) нет сетки — по струнам: удар без басовых струн прошлого аккорда — вверх.
 */
export function guessDirection(ev, grid, gridOk) {
  const timed = ev.notes.filter((n) => typeof n.heardT === 'number');
  if (timed.length >= 3) {
    // наклон «время от высоты»: сумма (высота − средняя)·(время − среднее)
    const mp = timed.reduce((s, n) => s + n.midi, 0) / timed.length, mt = timed.reduce((s, n) => s + n.heardT, 0) / timed.length;
    let cov = 0, varP = 0;
    for (const n of timed) { cov += (n.midi - mp) * (n.heardT - mt); varP += (n.midi - mp) ** 2; }
    const spread = varP > 0 ? (cov / varP) * (Math.max(...timed.map((n) => n.midi)) - Math.min(...timed.map((n) => n.midi))) : 0;
    if (Math.abs(spread) >= 0.012) return { dir: spread > 0 ? 'down' : 'up', by: 'время нот' };
  }
  if (gridOk) {
    const g = gridPosition(ev.t, grid);
    if (g.eighth >= 0) return { dir: g.onBeat ? 'down' : 'up', by: 'доля' };
  }
  return { dir: ev.thin ? 'up' : 'down', by: 'струны' };
}

/**
 * @param {{ title:string, bpm:number, duration:number, midiNotes?:any[]|null, bpNotes?:any[]|null,
 *           audio?:{x:Float32Array, sr:number}|null, params?:object, now?:string }} input
 *   midiNotes — ноты из guitar.mid (или null); bpNotes — ноты Basic Pitch (или null); audio — моно-звук гитары
 *   для уточнения времени по атакам (или null — тогда время остаётся как в источнике).
 */
export function makeChart(input) {
  const p = { ...DEFAULT_PARAMS, ...(input.params ?? {}) };
  const doubts = [];
  const steps = {};
  const hasMidi = !!input.midiNotes, hasBp = !!input.bpNotes;
  if (!hasMidi && !hasBp) throw new Error('нет нот: ни MIDI, ни Basic Pitch');
  const source = hasMidi && hasBp ? 'midi+basic-pitch' : hasMidi ? 'midi' : 'basic-pitch';
  const raw = hasMidi ? input.midiNotes : input.bpNotes;
  steps.rawNotes = raw.length;
  steps.source = source;

  // --- шаг 4а: чистка ---
  const removedLog = [];
  const cleaned = cleanNotes(raw, p);
  removedLog.push(...cleaned.log);
  const removed = { ...cleaned.removed, overtone: 0, noattack: 0, unheard: 0, unplaced: 0 };
  let notes = cleaned.notes;
  // то, что слышит Basic Pitch, чистим так же (плюс обертоны) — и для сверки, и когда это единственный источник
  let heard = null;
  if (hasBp) {
    const c = cleanNotes(input.bpNotes, p);
    const o = dropOvertones(c.notes, p);
    heard = o.notes;
    if (!hasMidi) {
      notes = heard;
      removed.overtone = o.removed;
      removedLog.push(...o.log);
    }
    steps.heardNotes = heard.length;
  }

  // --- шаг 3, сверка: MIDI против того, что слышно (сдвиг, октавы, «есть в MIDI — не слышно») ---
  const env = input.audio ? onsetEnvelopes(input.audio.x, input.audio.sr) : null;
  // Сначала грубо: если MIDI целиком уехал от записи дальше, чем достаёт окно уточнения, — подвигаем его к записи.
  // Точную цифру сдвига считаем позже, по уже уточнённым атакам (см. steps.shift).
  let coarse = 0, shiftBy = null, cmp = null;
  if (hasMidi) {
    const firsts = () => groupEvents(notes, p).events.map((e) => e.t);
    if (heard) {
      // Basic Pitch знает высоту нот, поэтому не путает сдвиг на долю с нулевым; но его времена сами плавают на 20–40 мс.
      // Поэтому по нему — только грубо, а точнее — по атакам рядом с его оценкой.
      cmp = compareSources(notes, heard, { tol: 0.07, maxShift: p.maxShift });
      if (cmp.support >= 0.3) {
        coarse = cmp.shift; shiftBy = 'ноты, которые слышит Basic Pitch';
        if (env) coarse += estimateShift(env, firsts().map((t) => t + coarse), 0.06).shift;
      }
    }
    if (shiftBy == null && env) {
      const est = estimateShift(env, firsts(), p.maxShift);
      // верим только явному выигрышу: иначе ровные восьмые «совпадают» и со сдвигом на долю
      if (est.gain >= 1.3 || Math.abs(est.shift) <= 0.03) { coarse = est.shift; shiftBy = 'атаки в записи'; }
    }
    // маленький сдвиг уточнение по атакам уберёт само; большой — убираем сейчас
    coarse = Math.abs(coarse) > p.refineWindow * 0.5 ? r3(coarse) : 0;
    if (coarse) notes = notes.map((n) => ({ ...n, t: n.t + coarse }));
  }
  // «нота слышна»: Basic Pitch либо начал её рядом, либо она у него в этот момент уже тянется
  // (повторный удар по тому же аккорду он часто слышит как одну длинную ноту, без нового начала)
  const sounding = (midi, t) => !!heard && heard.some((h) => h.midi === midi && h.t - 0.15 <= t && t <= h.t + Math.max(h.dur, 0.15));

  // времена нот, как их слышал Basic Pitch, — для догадки о направлении удара
  if (hasMidi && heard) {
    const again = compareSources(notes, heard, { tol: 0.07, maxShift: 0 });
    cmp = { ...again, shift: coarse, support: cmp.support };
    // сопоставляем заново, чтобы у каждой ноты MIDI было «когда её услышали»
    const used = new Set();
    for (const n of notes) {
      let best = null;
      for (const h of heard) { if (h.midi !== n.midi || used.has(h)) continue; const d = Math.abs(h.t - n.t); if (d <= 0.07 && (!best || d < Math.abs(best.t - n.t))) best = h; }
      if (best) { used.add(best); n.heardT = best.t; }
    }
  } else if (!hasMidi) {
    for (const n of notes) n.heardT = n.t;
  }

  // --- шаг 4б: события (удар боя — одно событие) ---
  const grouped = groupEvents(notes, p);
  removed.poly += grouped.removed;
  removedLog.push(...grouped.log);
  let events = grouped.events;

  // --- шаг 4в: время каждого события — по атаке в записи ---
  const timing = { refined: 0, soft: 0, notFound: 0, meanMoveMs: 0, maxMoveMs: 0 };
  if (env) {
    const ref = refineTimes(env, events, p.refineWindow);
    let sum = 0;
    const kept = [];
    events.forEach((e, i) => {
      const r = ref[i];
      e.srcT = e.t;
      if (r.found) {
        timing.refined++; if (r.soft) timing.soft++;
        sum += Math.abs(r.moved); timing.maxMoveMs = Math.max(timing.maxMoveMs, Math.abs(r.moved) * 1000);
        e.t = r.t;
        kept.push(e);
        return;
      }
      timing.notFound++;
      // атаки нет. Если и Basic Pitch ничего из этого события не слышал — ноты в записи нет: убираем (так ловятся
      // призраки обычной длины и силы). Если слышал или сверить не с чем — оставляем и пишем сомнение.
      const heardAny = e.notes.some((n) => typeof n.heardT === 'number' || sounding(n.midi, e.t));
      if (hasMidi && heard && !heardAny) {
        for (const n of e.notes) { removed.unheard++; removedLog.push({ t: e.t, midi: n.midi, why: 'unheard', text: `${noteName(n.midi)} есть в MIDI, а в записи нет ни атаки, ни самой ноты` }); }
        return;
      }
      // Только распознавание: нота без атаки — почти всегда призвук (отзвук прошлого аккорда, который модель «услышала заново»).
      // Да и сыграть её игроку нечем: попадание судится по атаке. Убираем; оставить — флаг --keep-no-attack 1.
      if (!hasMidi && !p.keepNoAttack) {
        for (const n of e.notes) { removed.noattack++; removedLog.push({ t: e.t, midi: n.midi, why: 'noattack', text: `${noteName(n.midi)} распознана, но атаки в записи рядом нет — похоже на отзвук` }); }
        return;
      }
      doubts.push({ t: r3(e.t), text: `${e.notes.map((n) => noteName(n.midi)).join(' ')}: рядом в записи нет атаки — время взято из ${hasMidi ? 'MIDI' : 'распознавания'}` });
      kept.push(e);
    });
    timing.meanMoveMs = timing.refined ? (sum / timing.refined) * 1000 : 0;
    // общий сдвиг MIDI относительно записи: грубая поправка плюс медиана того, на сколько уехали события при уточнении
    const moves = kept.filter((e) => e.t !== e.srcT).map((e) => e.t - e.srcT).sort((a, b) => a - b);
    timing.medianMoveMs = moves.length ? moves[moves.length >> 1] * 1000 : 0;
    events = kept;
  }
  steps.shiftCoarse = coarse;
  steps.shift = hasMidi ? r3(coarse + (timing.medianMoveMs ?? 0) / 1000) : 0;
  steps.shiftBy = hasMidi ? (env ? 'атаки в записи' : shiftBy) : null;
  steps.timing = timing;
  steps.cleanNotes = events.reduce((s, e) => s + e.notes.length, 0);

  // --- сомнения сверки (после сдвига; одно сомнение на событие, а не на каждую ноту аккорда) ---
  if (cmp) {
    for (const e of events) {
      const miss = e.notes.filter((n) => typeof n.heardT !== 'number' && !sounding(n.midi, e.srcT ?? e.t));
      if (!miss.length) continue;
      if (e.notes.length === 1) {
        const oct = cmp.octave.find((o) => o.midi.midi === e.notes[0].midi && Math.abs(o.midi.t - (e.srcT ?? e.t)) < 0.002);
        doubts.push({ t: r3(e.t), text: oct ? `октава: в MIDI ${noteName(e.notes[0].midi)}, в записи слышно ${noteName(oct.heard.midi)}` : `в MIDI есть ${noteName(e.notes[0].midi)}, в записи не слышно` });
      } else if (miss.length > e.notes.length / 2) {
        doubts.push({ t: r3(e.t), text: `в MIDI аккорд из ${e.notes.length} нот, в записи слышно только ${e.notes.length - miss.length}: нет ${miss.map((n) => noteName(n.midi)).join(', ')}` });
      }
    }
    // слышно, а в MIDI нет: только заметные ноты и не обертоны нот MIDI
    const midiAt = (t, pitch) => notes.some((n) => Math.abs(n.t - t) <= p.chordSpan && (n.midi === pitch));
    for (const h of cmp.onlyAudio) {
      if (h.vel < p.doubtVel) continue;
      if ([12, 19, 24, 28].some((d) => midiAt(h.t, h.midi - d))) continue; // обертон ноты, которая в MIDI есть
      // эта нота по MIDI уже звучит (взята раньше и ещё тянется): распознавание «переслышало» её на новом ударе
      if (notes.some((n) => n.midi === h.midi && n.t <= h.t + 0.15 && h.t <= n.t + n.dur + 0.15)) continue;
      if (cmp.octave.some((o) => o.heard === h)) continue;
      doubts.push({ t: r3(h.t), text: `в записи слышно ${noteName(h.midi)}, в MIDI её нет` });
    }
  }

  // MIDI почти не совпал с записью — скорее всего, он от другой версии трека (другой темп, другая партия)
  if (cmp) {
    const share = cmp.matched / Math.max(1, cmp.matched + cmp.onlyMidi.length + cmp.octave.length);
    steps.midiHeardShare = share;
    if (share < 0.5) doubts.unshift({ t: 0, text: `MIDI плохо совпадает с записью: распознавание слышит только ${Math.round(share * 100)} % его нот. Возможно, MIDI от другой версии трека — попробуй импорт с --no-midi и сравни превью` });
  }

  // --- шаг 5: раскладка по грифу ---
  const layout = layoutEvents(events.map((e) => ({ t: e.t, midis: e.notes.map((n) => n.midi) })), { maxFret: p.maxFret, maxStretch: p.maxStretch });
  const laid = [];
  events.forEach((e, i) => {
    const l = layout[i];
    for (const m of l.dropped) {
      removed.unplaced++;
      removedLog.push({ t: e.t, midi: m, why: 'unplaced', text: `${noteName(m)} не уложилась на гриф вместе с остальными нотами удара` });
      doubts.push({ t: r3(e.t), text: `${noteName(m)} не уложилась на гриф вместе с остальными нотами удара — убрана` });
    }
    if (!l.notes.length) return;
    const byMidi = new Map(e.notes.map((n) => [n.midi, n]));
    laid.push({ t: r3(e.t), dur: r3(Math.max(0.05, e.dur)), notes: l.notes.map((n) => ({ ...n, heardT: byMidi.get(n.midi)?.heardT })), srcT: e.srcT ?? e.t });
  });
  // одинаковое время после округления до миллисекунды не допускаем
  const hard = laid.filter((e, i) => i === 0 || e.t > laid[i - 1].t);

  // --- имена аккордов ---
  const names = nameEvents(hard);
  hard.forEach((e, i) => { if (names[i]) { e.name = names[i].name; e.root = names[i].root; } });

  // --- уровни сложности ---
  const { levels, grid } = buildLevels(hard, input.bpm, p);
  const gridOk = grid.fit >= 0.5;
  // направление удара — событиям из трёх и больше нот
  const dirOf = new Map();
  const dirBy = {};
  let fullest = 0;
  hard.forEach((e, i) => {
    if (e.notes.length < 3) { fullest = 0; return; }
    // «тонкий» удар: заметно меньше струн, чем у недавнего удара того же аккорда, и без его баса
    const prev = hard[i - 1];
    if (!prev || prev.name !== e.name || e.t - prev.t > 2) fullest = 0;
    fullest = Math.max(fullest, e.notes.length);
    e.thin = e.notes.length < fullest;
    const g = guessDirection(e, grid, gridOk);
    dirOf.set(e.t, g.dir);
    dirBy[g.by] = (dirBy[g.by] ?? 0) + 1;
  });
  for (const lvl of ['hard', 'medium', 'easy']) for (const e of levels[lvl]) if (dirOf.has(e.t)) e.dir = dirOf.get(e.t);
  const broken = checkOnlyRemoval(levels);
  if (broken.length) throw new Error(`уровни нарушают правило «только удаление»: ${broken.slice(0, 3).join('; ')}`);
  const stats = levelStats(levels);
  steps.dirBy = dirBy;

  doubts.sort((a, b) => a.t - b.t);
  removedLog.sort((a, b) => a.t - b.t);
  const chart = {
    title: input.title, bpm: input.bpm, offsetMs: 0, tuning: [...STANDARD_TUNING],
    duration: r3(input.duration),
    audio: {
      backing: 'backing.ogg', guitar: 'guitar.ogg',
      backing75: 'backing-75.ogg', guitar75: 'guitar-75.ogg', backing50: 'backing-50.ogg', guitar50: 'guitar-50.ogg',
    },
    levels,
    import: {
      source, importedAt: input.now ?? new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
      counts: stats.counts, notesPerSec: stats.notesPerSec, maxPerSec: stats.maxPerSec,
      doubts: doubts.slice(0, MAX_DOUBTS_IN_CHART), removed,
    },
  };
  return { chart, params: p, steps, removedLog, doubts, grid, compare: cmp, hardInternal: hard };
}
