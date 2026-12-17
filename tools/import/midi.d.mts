import type { SrcNote } from './types.mjs';
export function readMidiNotes(path: string): { notes: SrcNote[]; tracks: number; tempos: number[] };
