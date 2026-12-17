export interface WavInfo { channels: number; sampleRate: number; bits: number; float: boolean; frames: number; duration: number }
export function wavInfo(path: string): WavInfo;
export const LENGTH_OK: number;
export const LENGTH_WARN: number;
export function checkSongFolder(dir: string): { errors: string[]; warnings: string[]; stems: string[]; guitar: string | null; meta: any; infos: Record<string, WavInfo> };
