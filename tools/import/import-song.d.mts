import type { Made } from './pipeline.mjs';
import type { Params } from './types.mjs';
export const ANALYSIS_SR: number;
export interface ImportOptions { force?: boolean; noMidi?: boolean; noBp?: boolean; skipAudio?: boolean; params?: Params; command?: string; cacheDir?: string; log?: (s: string) => void }
export function importSong(dir: string, opts?: ImportOptions): Promise<Made & { kept: boolean; check: any; audio: any; report: string }>;
