// Ноты из guitar.mid: все дорожки (кроме ударных) в один список { midi, t, dur, vel }.
import { readFileSync } from 'node:fs';
import pkg from '@tonejs/midi';
const { Midi } = pkg;

/** @returns {{notes:{midi:number,t:number,dur:number,vel:number}[], tracks:number, tempos:number[]}} */
export function readMidiNotes(path) {
  const midi = new Midi(readFileSync(path));
  const notes = [];
  let tracks = 0;
  for (const tr of midi.tracks) {
    if (tr.channel === 9 || !tr.notes.length) continue; // десятый канал — барабаны
    tracks++;
    for (const n of tr.notes) notes.push({ midi: n.midi, t: n.time, dur: n.duration, vel: n.velocity });
  }
  notes.sort((a, b) => a.t - b.t || a.midi - b.midi);
  return { notes, tracks, tempos: midi.header.tempos.map((t) => Math.round(t.bpm * 100) / 100) };
}
