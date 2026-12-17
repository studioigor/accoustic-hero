import type { ChartEvent, Doubt, Grid, ImportedChart, Params, RemovedLine, SrcNote } from './types.mjs';
export interface MakeChartInput {
  title: string; bpm: number; duration: number;
  midiNotes?: SrcNote[] | null; bpNotes?: SrcNote[] | null;
  audio?: { x: Float32Array; sr: number } | null; params?: Params; now?: string;
}
export interface Made {
  chart: ImportedChart; params: Params; removedLog: RemovedLine[]; doubts: Doubt[]; grid: Grid;
  steps: { rawNotes: number; cleanNotes: number; source: string; heardNotes?: number; shift: number; shiftCoarse: number; shiftBy: string | null; midiHeardShare?: number;
    timing: { refined: number; soft: number; notFound: number; meanMoveMs: number; maxMoveMs: number; medianMoveMs?: number }; dirBy: Record<string, number> };
  compare: { shift: number; support: number; matched: number; onlyMidi: SrcNote[]; onlyAudio: SrcNote[]; octave: unknown[] } | null;
  hardInternal: (ChartEvent & { srcT: number; root?: number })[];
}
export function makeChart(input: MakeChartInput): Made;
export function guessDirection(ev: unknown, grid: Grid, gridOk: boolean): { dir: 'down' | 'up'; by: string };
