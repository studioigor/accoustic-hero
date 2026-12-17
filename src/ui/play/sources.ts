import { audioContext } from '../../audio/clock';
import { listInputs, openMic, type MicInput } from '../../audio/mic';
import { LevelTap } from '../../audio/level';


export interface Source {
  kind: 'mic' | 'file';
  node: AudioNode;
  /** часы AudioContext в момент «ноль файла»: для записи — её старт, для микрофона — момент открытия */
  t0: number;
  label: string;
  deviceId?: string;
  tap: LevelTap;
  stop(): void;
}

export async function loadBuffer(ctx: AudioContext, url: string): Promise<AudioBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Не удалось загрузить аудио");
  return ctx.decodeAudioData(await res.arrayBuffer());
}

export async function openMicSource(deviceId?: string): Promise<Source> {
  const ctx = audioContext();
  await ctx.resume();
  const m: MicInput = await openMic(ctx, deviceId);
  const tap = new LevelTap(ctx, m.source);
  return {
    kind: 'mic', node: m.source, t0: ctx.currentTime, label: m.deviceLabel,
    deviceId: m.stream.getAudioTracks()[0]?.getSettings().deviceId,
    tap,
    stop() { m.stop(); tap.analyser.disconnect(); },
  };
}


export async function inputList() {
  try { return await listInputs(); } catch { return []; }
}

// При отключении сохранённого входа браузер может вернуть ошибку без текста.
export function unavailableMicHint(error: unknown): string | null {
  if (!(error instanceof Error) || !['OverconstrainedError', 'NotFoundError'].includes(error.name)) return null;
  return 'Микрофон недоступен. Подключи его или выбери другой вход в настройках.';
}

/**
 * Подсказки по уровню: «тихо» — если за последние 3 с громче −42 дБ не было ни разу, пока игра ждёт нот;
 * «перегруз» — пик дошёл до 0 дБ за последнюю секунду.
 */
export class LevelWatch {
  private peaks: { t: number; db: number; clip: boolean }[] = [];
  push(t: number, db: number, peak: number, clip: boolean) {
    const pdb = 20 * Math.log10(peak + 1e-9);
    this.peaks.push({ t, db: Math.max(db, pdb - 9), clip });
    while (this.peaks.length && this.peaks[0].t < t - 3) this.peaks.shift();
  }
  verdict(t: number, expectingNotes: boolean): 'quiet' | 'clip' | null {
    if (this.peaks.some((p) => p.clip && p.t > t - 1)) return 'clip';
    if (expectingNotes && this.peaks.length > 20 && Math.max(...this.peaks.map((p) => p.db)) < -42) return 'quiet';
    return null;
  }
}

export const HINT_QUIET = 'Тихо: микрофон в 20–30 см от гитары, на 12-й лад';
export const HINT_CLIP = 'Перегруз: отодвинь микрофон или убавь чувствительность';
