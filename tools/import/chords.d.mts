export function chordName(midis: number[]): { name: string; root: number } | null;
export function nameEvents(events: { t: number; notes: { midi: number }[] }[], holdSec?: number): ({ name: string; root: number } | null)[];
