// Шаг 4 импорта, чистая часть (без диска): чистка нот и сборка событий.
// Нота здесь — { midi, t, dur, vel } (время в секундах, сила 0…1), как её дал MIDI или Basic Pitch.
import { DEFAULT_PARAMS } from './params.mjs';

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (midi) => `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
/** 42.345 → «0:42.3» — таймкоды в отчёте. */
export const timecode = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/**
 * Чистка: только диапазон гитары, без слишком коротких и тихих нот, без повторов одной ноты в одном ударе.
 * «Призрак» — нота и короткая, и тихая сразу (так выглядят артефакты распознавания в MIDI из Suno).
 * @returns {{notes:any[], removed:Record<string,number>, log:{t:number,midi:number,why:string,text:string}[]}}
 */
export function cleanNotes(input, params = {}) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const removed = { ghost: 0, short: 0, quiet: 0, range: 0, dup: 0, poly: 0 };
  const log = [];
  const drop = (n, why, text) => { removed[why]++; log.push({ t: n.t, midi: n.midi, why, text }); };
  const sorted = [...input].sort((a, b) => a.t - b.t || a.midi - b.midi);
  let notes = [];
  for (const n of sorted) {
    const short = n.dur < p.minDur, quiet = n.vel < p.minVel;
    if (short && quiet) drop(n, 'ghost', `${noteName(n.midi)} — призрак: ${Math.round(n.dur * 1000)} мс и сила ${n.vel.toFixed(2)}`);
    else if (n.midi < p.minMidi || n.midi > p.maxMidi) drop(n, 'range', `${noteName(n.midi)} вне диапазона гитары (${noteName(p.minMidi)}…${noteName(p.maxMidi)})`);
    else if (short) drop(n, 'short', `${noteName(n.midi)} слишком короткая: ${Math.round(n.dur * 1000)} мс`);
    else if (quiet) drop(n, 'quiet', `${noteName(n.midi)} слишком тихая: сила ${n.vel.toFixed(2)}`);
    else notes.push({ ...n });
  }
  // одна и та же нота дважды почти одновременно — оставляем ту, что громче и длиннее
  const out = [];
  for (const n of notes) {
    const twin = out.findLast((m) => m.midi === n.midi && n.t - m.t <= p.chordSpan);
    if (!twin) { out.push(n); continue; }
    drop(n, 'dup', `${noteName(n.midi)} дважды в одном ударе`);
    if (n.vel * n.dur > twin.vel * twin.dur) { twin.dur = n.dur; twin.vel = n.vel; }
  }
  return { notes: out, removed, log };
}

/**
 * Только для нот из Basic Pitch: «эхо-обертоны». Распознавание часто слышит у громкой ноты ещё и её обертон —
 * ту же ноту на октаву (или октаву с квинтой, две октавы) выше, начавшуюся в тот же миг, но заметно тише.
 * Убираем такую, если она тише основной в overtoneRatio раз и больше. В аккордах настоящие октавы звучат
 * почти так же громко, как бас, поэтому правило работает только там, где вместе началось не больше overtoneMaxNotes нот.
 * @returns {{notes:any[], removed:number, log:any[]}}
 */
export function dropOvertones(input, params = {}) {
  const p = { ...DEFAULT_PARAMS, ...params };
  if (!(p.overtoneRatio > 0)) return { notes: [...input], removed: 0, log: [] };
  const notes = [...input].sort((a, b) => a.t - b.t || a.midi - b.midi);
  const log = [], out = [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    let ghostOf = null;
    // в ударе боя (много нот разом) октавы настоящие — правило только для одиночных нот и двузвучий
    let together = 1;
    for (let j = i - 1; j >= 0 && n.t - notes[j].t <= p.chordSpan; j--) together++;
    for (let j = i + 1; j < notes.length && notes[j].t - n.t <= p.chordSpan; j++) together++;
    if (together > p.overtoneMaxNotes) { out.push(n); continue; }
    for (let j = i - 1; j >= 0 && n.t - notes[j].t <= p.chordSpan; j--) if (isOvertone(notes[j], n, p)) { ghostOf = notes[j]; break; }
    for (let j = i + 1; !ghostOf && j < notes.length && notes[j].t - n.t <= p.chordSpan; j++) if (isOvertone(notes[j], n, p)) ghostOf = notes[j];
    if (ghostOf) log.push({ t: n.t, midi: n.midi, why: 'overtone', text: `${noteName(n.midi)} — обертон ноты ${noteName(ghostOf.midi)} (сила ${n.vel.toFixed(2)} против ${ghostOf.vel.toFixed(2)})` });
    else out.push(n);
  }
  return { notes: out, removed: log.length, log };
}
const OVERTONE_STEPS = [12, 19, 24, 28];
const isOvertone = (base, n, p) => OVERTONE_STEPS.includes(n.midi - base.midi) && n.vel < base.vel * p.overtoneRatio;

/**
 * Ноты, начавшиеся почти вместе (удар боя с разносом струн), — одно событие-аккорд.
 * Новое событие начинается, когда разрыв до прошлой ноты больше chordGap или весь удар стал бы длиннее chordSpan.
 * Не больше maxPoly нот в событии: лишние (самые тихие) убираются и попадают в журнал.
 * @returns {{events:{t:number,dur:number,notes:{midi:number,t:number,dur:number,vel:number}[]}[], removed:number, log:any[]}}
 */
export function groupEvents(notes, params = {}) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const events = [];
  const log = [];
  let removed = 0;
  let cur = null, last = -Infinity;
  for (const n of [...notes].sort((a, b) => a.t - b.t || a.midi - b.midi)) {
    if (!cur || n.t - last > p.chordGap || n.t - cur.t > p.chordSpan) { cur = { t: n.t, dur: 0, notes: [] }; events.push(cur); }
    cur.notes.push(n);
    last = n.t;
  }
  for (const e of events) {
    if (e.notes.length > p.maxPoly) {
      const byVel = [...e.notes].sort((a, b) => b.vel - a.vel || a.midi - b.midi);
      for (const n of byVel.slice(p.maxPoly)) {
        removed++;
        log.push({ t: n.t, midi: n.midi, why: 'poly', text: `${noteName(n.midi)} — седьмая нота в ударе, на гитаре шесть струн` });
      }
      const keep = new Set(byVel.slice(0, p.maxPoly));
      e.notes = e.notes.filter((n) => keep.has(n));
    }
    e.notes.sort((a, b) => a.midi - b.midi);
    e.dur = Math.max(...e.notes.map((n) => n.t + n.dur)) - e.t;
    e.vel = Math.max(...e.notes.map((n) => n.vel));
  }
  return { events, removed, log };
}
