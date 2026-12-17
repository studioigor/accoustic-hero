// рекорды по песне и уровню — в localStorage, чтобы меню показывало звёзды, а результат — «НОВЫЙ РЕКОРД».
import type { LevelName } from '../../game/chart';

export interface Best { score: number; acc: number; stars: number; combo: number }
const KEY = 'acoustic-hero.best';

/** Звёзды по точности: 97 % — пять, 90 — четыре, 75 — три, 50 — две, иначе одна. */
export const starsFor = (acc: number) => (acc >= 0.97 ? 5 : acc >= 0.9 ? 4 : acc >= 0.75 ? 3 : acc >= 0.5 ? 2 : acc > 0 ? 1 : 0);

function all(): Record<string, Best> {
  try { return JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}'); } catch { return {}; }
}
export function getBest(slug: string, level: LevelName): Best | null { return all()[`${slug}:${level}`] ?? null; }
/** Записать, если лучше. Возвращает true — новый рекорд. */
export function putBest(slug: string, level: LevelName, b: Best): boolean {
  const m = all(), k = `${slug}:${level}`, old = m[k];
  if (old && old.score >= b.score) return false;
  m[k] = b;
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(m)); } catch { /* приватный режим */ }
  return true;
}
