import type { ChartNote } from './types.mjs';
export const STANDARD_TUNING: number[];
export const LAYOUT_DEFAULTS: { tuning: number[]; maxFret: number; maxStretch: number; move: number; lowPos: number; press: number; highFret: number; skip: number; maxCands: number };
export function fingerings(midis: number[], opts?: Partial<typeof LAYOUT_DEFAULTS>): ChartNote[][];
export function layoutEvents(events: { t: number; midis: number[] }[], opts?: Partial<typeof LAYOUT_DEFAULTS>): { notes: ChartNote[]; pos: number; dropped: number[] }[];
