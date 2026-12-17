import type { Params, SrcNote } from './types.mjs';
export const BP_SAMPLE_RATE: number;
export const BP_FPS: number;
export const BP_PITCHES: number;
export const BP_MIDI_OFFSET: number;
export interface BpRaw { nFrames: number; frames: Uint8Array; onsets: Uint8Array; model?: string; seconds?: number | null; backend?: string }
export function packRaw(raw: BpRaw): Buffer;
export function unpackRaw(buf: Buffer | Uint8Array): BpRaw;
export function runModel(x: Float32Array, onProgress?: ((p: number) => void) | null): Promise<BpRaw>;
export function rawForFile(wavPath: string, cacheDir: string, decode: (path: string, sr: number) => Float32Array, log?: ((s: string) => void) | null): Promise<BpRaw & { cached: boolean; cacheFile: string }>;
export function notesFromRaw(raw: BpRaw, params?: Params): SrcNote[];
