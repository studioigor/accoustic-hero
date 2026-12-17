// Настройки игры и их хранение между сеансами.
import type { LevelName } from './chart';

export interface GameConfig {
  /** Окно попадания по времени атаки, ± мс. */
  hitWindowMs: number;
  /** Допуск по высоте, ± центов. */
  pitchToleranceCents: number;
  /** «Perfect» — атака ближе этого к ноте, ± мс. Остальные попадания в окне — «good». */
  perfectWindowMs: number;
  /** Перевернуть струны: шестая сверху (по умолчанию первая сверху, как в табулатуре). */
  flipStrings: boolean;
  /** Поправка на задержку входа, мс. */
  inputOffsetMs: number;
  /** Поправка на задержку картинки, мс. */
  videoOffsetMs: number;
  /**
   * Строгость проверки аккордов. Функция chordNeed в chords.ts вычисляет минимальное
   * число нот, которое нужно услышать, чтобы засчитать удар.
   */
  chordLevel: LevelName;
  /** Сложность гитарной партии (levels.easy, medium, hard в chart.json). */
  songLevel: LevelName;
  /** Скорость песни, % — импорт заранее готовит замедленное аудио. */
  songSpeed: 50 | 75 | 100;
  /** Громкость минусовки и гитарной партии в наушниках, от 0 до 1. */
  backingVolume: number;
  guitarVolume: number;
  /** Качество 3D-сцены. auto — сцена сама упрощается при просадке кадров. */
  stageQuality: 'auto' | 'high' | 'medium' | 'low';
  /** Выбранный вход (deviceId микрофона), пусто — вход по умолчанию. */
  inputDeviceId: string;
}

export const DEFAULT_CONFIG: GameConfig = {
  hitWindowMs: 100,
  pitchToleranceCents: 50,
  perfectWindowMs: 35,
  flipStrings: false,
  inputOffsetMs: 0,
  videoOffsetMs: 0,
  chordLevel: 'medium',
  songLevel: 'medium',
  songSpeed: 100,
  backingVolume: 0.9,
  guitarVolume: 0.35,
  stageQuality: 'auto',
  inputDeviceId: '',
};

const KEY = 'acoustic-hero.config';

export function loadConfig(): GameConfig {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    return raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : { ...DEFAULT_CONFIG };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(cfg: GameConfig) {
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(cfg)); } catch { /* приватный режим */ }
}
