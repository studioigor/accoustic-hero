// Общие типы импорта (для тестов на TypeScript).
export interface SrcNote { midi: number; t: number; dur: number; vel: number; heardT?: number }
export interface RemovedLine { t: number; midi: number; why: string; text: string }
export interface Doubt { t: number; text: string }
export interface ChartNote { string: number; fret: number; midi: number }
export interface ChartEvent { t: number; dur: number; notes: ChartNote[]; name?: string; dir?: 'down' | 'up' }
export interface Levels { hard: ChartEvent[]; medium: ChartEvent[]; easy: ChartEvent[] }
export interface Grid { period: number; phase: number; barPhase: number; bpm: number; fit: number }
export type Params = Record<string, number>;
export interface ImportInfo {
  source: 'midi' | 'basic-pitch' | 'midi+basic-pitch'; importedAt: string;
  counts: Record<'hard' | 'medium' | 'easy', number>; notesPerSec: Record<'hard' | 'medium' | 'easy', number>;
  maxPerSec: Record<'hard' | 'medium' | 'easy', number>; doubts: Doubt[]; removed: Record<string, number>;
}
export interface ImportedChart {
  title: string; bpm: number; offsetMs: number; tuning: number[]; duration: number;
  audio: { backing: string; guitar: string; [k: string]: string }; levels: Levels; import: ImportInfo;
}
