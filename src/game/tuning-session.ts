// Сессия настройки: какая струна сейчас звучит и какие уже настроены.
// Без DOM — проверяется тестами на записях. Струна считается настроенной,
// когда держится в пределах ±inTuneCents не меньше holdSec подряд.
import { STANDARD_TUNING, STRING_LABELS, noteName, openMidi } from './music';

export interface TuningInput {
  midi: number | null;
  cents: number | null;
  stable: boolean;
}

export interface StringState {
  string: number;      // 1…6
  label: string;       // e B G D A E
  midi: number;        // открытая струна
  name: string;        // «E2»
  tuned: boolean;
  cents: number | null; // последнее отклонение, пока струна звучала
  hold: number;        // сколько секунд держится в зелёной зоне
}

export interface TuningOptions {
  inTuneCents: number;  // точность ±5 центов
  holdSec: number;      // столько держать в зоне, чтобы струна «защёлкнулась»
  detuneCents: number;  // ушла дальше — снова не настроена
}

export const DEFAULT_TUNING_OPTIONS: TuningOptions = { inTuneCents: 5, holdSec: 0.6, detuneCents: 15 };

export interface TuningEvent { locked: number | null; unlocked: number | null; allTuned: boolean }

export class TuningSession {
  readonly strings: StringState[];
  active: number | null = null;
  private wasAll = false;

  constructor(readonly opts: TuningOptions = DEFAULT_TUNING_OPTIONS, tuning: readonly number[] = STANDARD_TUNING) {
    this.strings = [6, 5, 4, 3, 2, 1].map((s) => {
      const midi = openMidi(s, tuning);
      return { string: s, label: STRING_LABELS[s - 1], midi, name: noteName(midi), tuned: false, cents: null, hold: 0 };
    });
  }

  byString(s: number) { return this.strings.find((x) => x.string === s)!; }
  get tunedCount() { return this.strings.filter((s) => s.tuned).length; }

  /** Звучит открытая струна? Тогда её номер. */
  matchString(midi: number | null): StringState | null {
    if (midi == null) return null;
    return this.strings.find((s) => s.midi === midi) ?? null;
  }

  update(r: TuningInput, dt: number): TuningEvent {
    const ev: TuningEvent = { locked: null, unlocked: null, allTuned: false };
    const st = r.stable && r.cents != null ? this.matchString(r.midi) : null;
    for (const s of this.strings) if (s !== st) s.hold = 0;
    this.active = st?.string ?? null;
    if (st && r.cents != null) {
      st.cents = r.cents;
      const a = Math.abs(r.cents);
      if (a <= this.opts.inTuneCents) {
        st.hold += dt;
        if (!st.tuned && st.hold >= this.opts.holdSec) { st.tuned = true; ev.locked = st.string; }
      } else {
        st.hold = 0;
        if (st.tuned && a > this.opts.detuneCents) { st.tuned = false; ev.unlocked = st.string; }
      }
    }
    const all = this.tunedCount === 6;
    ev.allTuned = all && !this.wasAll;
    this.wasAll = all;
    return ev;
  }

  reset() {
    for (const s of this.strings) { s.tuned = false; s.cents = null; s.hold = 0; }
    this.active = null; this.wasAll = false;
  }
}
