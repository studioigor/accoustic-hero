import type { Params, RemovedLine, SrcNote } from './types.mjs';
export function noteName(midi: number): string;
export function timecode(t: number): string;
export function cleanNotes(notes: SrcNote[], params?: Params): { notes: SrcNote[]; removed: Record<string, number>; log: RemovedLine[] };
export function dropOvertones(notes: SrcNote[], params?: Params): { notes: SrcNote[]; removed: number; log: RemovedLine[] };
export interface SrcEvent { t: number; dur: number; vel: number; notes: SrcNote[] }
export function groupEvents(notes: SrcNote[], params?: Params): { events: SrcEvent[]; removed: number; log: RemovedLine[] };
