// Очки и комбо. Чистый TS: на входе решения судьи (judge.ts), на выходе — счёт.
//
// Правила простые:
//   • попадание «good» — 50 очков, «perfect» — 100, умноженные на множитель;
//   • множитель растёт от комбо (попаданий подряд): x1, с 10 подряд — x2, с 20 — x3, с 30 — x4 (десятое попадание
//     уже считается с x2);
//   • промах и «не та нота» очков не дают и сбрасывают комбо в ноль (множитель снова x1);
//   • лишние ноты мимо окон судья не присылает — они ничего не стоят.

import type { Judgment } from './judge';

export interface ScoreRules {
  /** Очки за «good» и за «perfect» (до множителя). */
  good: number;
  perfect: number;
  /** С какого комбо какой множитель: comboSteps[i] попаданий подряд → x(i + 2). */
  comboSteps: number[];
}

export const SCORE_RULES: ScoreRules = { good: 50, perfect: 100, comboSteps: [10, 20, 30] };

export interface ScoreStats {
  /** Сколько событий чарта уже оценено. */
  judged: number;
  hits: number;
  perfect: number;
  good: number;
  misses: number;
  wrong: number;
  /** Доля попаданий среди оценённых, 0…1. */
  accuracy: number;
  /** Средняя ошибка тайминга попаданий со знаком, мс (+ — играет позже): по ней видно, нужна ли калибровка. */
  meanMs: number;
  /** Средняя ошибка по модулю, мс. */
  meanAbsMs: number;
  /** Медиана ошибки со знаком, мс. */
  medianMs: number;
  score: number;
  maxCombo: number;
}

/** Множитель для комбо. */
export function multiplierFor(combo: number, rules: ScoreRules = SCORE_RULES): number {
  let m = 1;
  for (const step of rules.comboSteps) if (combo >= step) m++;
  return m;
}

export class ScoreKeeper {
  score = 0;
  combo = 0;
  maxCombo = 0;
  readonly rules: ScoreRules;

  private nPerfect = 0;
  private nGood = 0;
  private nMiss = 0;
  private nWrong = 0;
  private readonly deltas: number[] = [];

  constructor(rules: Partial<ScoreRules> = {}) {
    this.rules = { ...SCORE_RULES, ...rules };
  }

  /** Текущий множитель (от комбо). */
  get multiplier(): number { return multiplierFor(this.combo, this.rules); }

  /** Учесть решение судьи. gained — сколько очков оно принесло, multiplier — множитель после него. */
  apply(j: Pick<Judgment, 'grade' | 'hit' | 'deltaMs'>): { gained: number; multiplier: number } {
    let gained = 0;
    if (j.hit) {
      this.combo++;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      const perfect = j.grade === 'perfect';
      if (perfect) this.nPerfect++; else this.nGood++;
      gained = (perfect ? this.rules.perfect : this.rules.good) * this.multiplier;
      this.score += gained;
      if (j.deltaMs != null) this.deltas.push(j.deltaMs);
    } else {
      this.combo = 0;
      if (j.grade === 'wrong') this.nWrong++; else this.nMiss++;
    }
    return { gained, multiplier: this.multiplier };
  }

  stats(): ScoreStats {
    const hits = this.nPerfect + this.nGood, judged = hits + this.nMiss + this.nWrong;
    const d = this.deltas, n = d.length;
    let sum = 0, abs = 0;
    for (const v of d) { sum += v; abs += Math.abs(v); }
    const sorted = [...d].sort((a, b) => a - b);
    const median = n ? (n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2) : 0;
    return {
      judged, hits, perfect: this.nPerfect, good: this.nGood, misses: this.nMiss, wrong: this.nWrong,
      accuracy: judged ? hits / judged : 0,
      meanMs: n ? sum / n : 0, meanAbsMs: n ? abs / n : 0, medianMs: median,
      score: this.score, maxCombo: this.maxCombo,
    };
  }

  reset(): void {
    this.score = 0; this.combo = 0; this.maxCombo = 0;
    this.nPerfect = 0; this.nGood = 0; this.nMiss = 0; this.nWrong = 0; this.deltas.length = 0;
  }
}
