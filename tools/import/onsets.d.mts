export const ONSET_DEFAULTS: Record<string, number>;
export interface OnsetEnv { sr: number; step: number; n: number; dt: number; [k: string]: unknown }
export function onsetEnvelopes(x: Float32Array, sr: number, opts?: Record<string, number>): OnsetEnv;
export function findOnset(env: OnsetEnv, from: number, to: number, prefer?: number): { t: number; riseDb: number; flux: number; soft: boolean } | null;
export function estimateShift(env: OnsetEnv, times: number[], maxShift?: number): { shift: number; gain: number; score: number };
export function refineTimes(env: OnsetEnv, events: { t: number }[], window?: number): { t: number; found: boolean; soft: boolean; riseDb: number; flux: number; moved: number }[];
export function strongOnsets(env: OnsetEnv, minRiseDb?: number, minGap?: number): number[];
export function tempoBias(envOrig: OnsetEnv, envSlow: OnsetEnv, speed: number): { biasMs: number; spreadMs: number; used: number };
