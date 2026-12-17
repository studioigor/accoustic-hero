import type { Doubt, SrcNote } from './types.mjs';
type N = { midi: number; t: number };
export function matchNotes(a: N[], b: N[], tol?: number): { pairs: [number, number][]; onlyA: number[]; onlyB: number[] };
export function scoreNotes(ref: N[], est: N[], tol?: number): { ref: number; est: number; matched: number; recall: number; precision: number; f1: number; meanAbsMs: number; medianMs: number; match: { pairs: [number, number][]; onlyA: number[]; onlyB: number[] } };
export function estimatePairShift(a: N[], b: N[], maxShift?: number): { shift: number; support: number };
export function compareSources(midi: SrcNote[], heard: SrcNote[], opts?: { tol?: number; maxShift?: number }): { shift: number; support: number; matched: number; onlyMidi: SrcNote[]; onlyAudio: SrcNote[]; octave: { midi: SrcNote; heard: SrcNote }[]; doubts: (Doubt & { kind: string })[] };
