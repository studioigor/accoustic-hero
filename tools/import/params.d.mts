import type { Params } from './types.mjs';
export const PARAM_DEFS: Record<string, { value: number; flag: string; about: string }>;
export const DEFAULT_PARAMS: Params;
export function paramByFlag(flag: string): string | null;
