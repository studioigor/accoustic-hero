// Оценка задержки входного сигнала по серии ударов под метроном.
//
// Игрок 16 раз играет ноту под щелчки метронома. Игра знает, когда щелчки ДОЛЖНЫ были прозвучать (доли, beats),
// и слышит, когда пришли атаки (onsets). Разница — смещение входа: в ней задержка наушников, микрофона,
// браузера и привычка самого игрока. Потом это число вычитается из времени каждой сыгранной ноты.
//
// Считаем устойчиво — человек не робот:
//   1) каждой доле — ближайшая атака (не дальше maxDeltaMs); лишние удары между долями не мешают, пропуски — тоже;
//   2) грубая оценка — медиана; потом доли пересопоставляются уже вокруг неё (чтобы при большом смещении
//      не цеплять чужие удары);
//   3) выбросы (дальше outlierMs и 2,5 «сигм» от медианы) отбрасываются;
//   4) ответ — усечённое среднее оставшихся; разброс — их стандартное отклонение;
//   5) годных ударов меньше minUsed или разброс больше maxSpreadMs — ok = false и объяснение, что не так.
//
// Время — в секундах на любой общей шкале (в браузере — часы AudioContext), смещение — в миллисекундах,
// плюс — «вход приходит позже доли».

export interface OffsetOptions {
  /** Сколько годных ударов нужно для ответа. */
  minUsed: number;
  /** Атака дальше этого от доли — не к ней, мс. Не больше половины расстояния между долями. */
  maxDeltaMs: number;
  /** Выброс — дальше этого от медианы, мс (и дальше 2,5 «сигм» — что больше). */
  outlierMs: number;
  /** Разброс (стандартное отклонение годных) больше этого, мс — «играл не в такт». */
  maxSpreadMs: number;
  /** Усечение: такую долю самых ранних и самых поздних ударов не берём в среднее. */
  trim: number;
}

export const OFFSET_DEFAULTS: OffsetOptions = {
  minUsed: 8,
  maxDeltaMs: 300,
  outlierMs: 45,
  maxSpreadMs: 40,
  trim: 0.15,
};

export interface OffsetEstimate {
  /** Смещение, мс: на сколько вход приходит позже доли. NaN, если годных ударов нет совсем. */
  offsetMs: number;
  /** Сколько ударов вошло в оценку… */
  used: number;
  /** …из скольких долей. */
  total: number;
  /** Разброс годных ударов (стандартное отклонение), мс. */
  spreadMs: number;
  /** По долям: какая атака к ней пришлась (null — не было) и вошла ли в оценку. */
  perBeat: { beat: number; deltaMs: number | null; used: boolean }[];
  /** Оценке можно верить. */
  ok: boolean;
  /** Если нет — почему, простыми словами. */
  why?: string;
}

const median = (a: number[]): number => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y), n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

/** Каждой доле — ближайшая к (доля + centerMs) атака в пределах ±maxMs; одна атака — не больше чем одной доле. */
function assign(beats: number[], onsets: number[], centerMs: number, maxMs: number): (number | null)[] {
  const out: (number | null)[] = new Array(beats.length).fill(null);
  const cost: number[] = new Array(beats.length).fill(Infinity);
  for (const t of onsets) {
    // ближайшая к этой атаке доля
    let bi = -1, bd = Infinity;
    for (let i = 0; i < beats.length; i++) {
      const d = Math.abs((t - beats[i]) * 1000 - centerMs);
      if (d < bd) { bd = d; bi = i; }
    }
    if (bi >= 0 && bd <= maxMs && bd < cost[bi]) { cost[bi] = bd; out[bi] = (t - beats[bi]) * 1000; }
  }
  return out;
}

/** Слова для объяснений: калибровка звука говорит про удары и щелчки, калибровка картинки — про нажатия и метку. */
interface Words { many: string; one: string; near: string; each: string; under: string; between: string }
const SOUND_WORDS: Words = { many: 'ударов', one: 'удар', near: 'рядом со щелчками', each: 'на каждый щелчок', under: 'ровно под щелчки', between: 'между щелчками — играй точно в щелчок' };
const VIDEO_WORDS: Words = { many: 'нажатий', one: 'нажатие', near: 'рядом с проходами метки', each: 'на каждый проход метки', under: 'ровно когда метка на линии', between: 'между проходами метки — жми точно когда метка на линии' };

function estimate(beats: number[], onsets: number[], o: OffsetOptions, word: Words): OffsetEstimate {
  const total = beats.length;
  // расстояние между долями — чтобы не цеплять удары соседней доли
  const gaps: number[] = [];
  for (let i = 1; i < beats.length; i++) gaps.push((beats[i] - beats[i - 1]) * 1000);
  const gap = gaps.length ? median(gaps) : Infinity;
  const maxMs = Math.min(o.maxDeltaMs, 0.5 * gap);

  // 1–2) грубо вокруг нуля, потом вокруг медианы
  let deltas = assign(beats, onsets, 0, maxMs);
  let got = deltas.filter((d): d is number => d !== null);
  if (got.length >= 3) {
    const m0 = median(got);
    deltas = assign(beats, onsets, m0, Math.min(maxMs, 0.45 * gap));
    got = deltas.filter((d): d is number => d !== null);
  }
  const perBeat = beats.map((beat, i) => ({ beat, deltaMs: deltas[i], used: false }));
  if (!got.length) {
    return { offsetMs: NaN, used: 0, total, spreadMs: NaN, perBeat, ok: false, why: `нет ни одного ${word.one === 'удар' ? 'удара' : 'нажатия'} ${word.near}` };
  }

  // 3) выбросы
  const m = median(got);
  const sigma = 1.4826 * median(got.map((d) => Math.abs(d - m)));
  const lim = Math.max(o.outlierMs, 2.5 * sigma);
  const kept: number[] = [];
  for (const p of perBeat) if (p.deltaMs !== null && Math.abs(p.deltaMs - m) <= lim) { p.used = true; kept.push(p.deltaMs); }

  // 4) усечённое среднее и разброс
  const s = [...kept].sort((x, y) => x - y);
  const cut = s.length >= 5 ? Math.floor(o.trim * s.length) : 0;
  const core = s.slice(cut, s.length - cut);
  const offsetMs = core.reduce((a, v) => a + v, 0) / core.length;
  const mean = kept.reduce((a, v) => a + v, 0) / kept.length;
  const spreadMs = Math.sqrt(kept.reduce((a, v) => a + (v - mean) * (v - mean), 0) / kept.length);

  // 5) можно ли верить
  let why: string | undefined;
  if (kept.length < o.minUsed) {
    why = got.length < o.minUsed
      ? `мало ${word.many}: ${got.length} из ${total} — нужен ${word.one} ${word.each} (хотя бы ${o.minUsed})`
      : `${word.many} в такт только ${kept.length} из ${total} — попробуй ещё раз, ${word.under}`;
  } else if (spreadMs > o.maxSpreadMs) {
    why = `неровно: разброс ±${Math.round(spreadMs)} мс — попробуй ещё раз, ${word.under}`;
  } else if (Number.isFinite(gap) && Math.abs(offsetMs) > 0.4 * gap) {
    why = `${word.many === 'ударов' ? 'удары' : 'нажатия'} приходятся ${word.between}`;
  }
  return { offsetMs, used: kept.length, total, spreadMs, perBeat, ok: !why, ...(why ? { why } : null) };
}

/**
 * Смещение входа по игре под метроном.
 * @param beats  когда должны были прозвучать щелчки (доли), сек
 * @param onsets когда пришли атаки, сек (та же шкала)
 */
export function estimateOffset(beats: number[], onsets: number[], opts: Partial<OffsetOptions> = {}): OffsetEstimate {
  return estimate(beats, onsets, { ...OFFSET_DEFAULTS, ...opts }, SOUND_WORDS);
}

/**
 * Поправка картинки: игрок жмёт пробел, когда метка на экране проходит линию. Та же математика, что у звука;
 * плюс — «нажатия позже, чем метка была нарисована на линии», то есть картинка приходит к глазам с опозданием.
 * Глазами попадать труднее, чем на слух, — допуск на разброс шире.
 * @param flashTimes когда метка была на линии по часам игры, сек
 * @param tapTimes   когда нажат пробел, сек (та же шкала)
 */
export function estimateVideoOffset(flashTimes: number[], tapTimes: number[], opts: Partial<OffsetOptions> = {}): OffsetEstimate {
  return estimate(flashTimes, tapTimes, { ...OFFSET_DEFAULTS, minUsed: 6, maxSpreadMs: 55, outlierMs: 60, ...opts }, VIDEO_WORDS);
}

/** Доли метронома: count щелчков с шагом 60 / bpm, первый — в start (сек). */
export function metronomeBeats(start: number, bpm: number, count: number): number[] {
  const step = 60 / bpm;
  return Array.from({ length: count }, (_, i) => start + i * step);
}

export interface CalibrationPlan {
  /** Темп метронома. */
  bpm: number;
  /** Сколько долей играть. */
  count: number;
  /** Сколько щелчков отсчёта перед ними («раз-два-три-четыре»). */
  countIn: number;
}

export const CALIBRATION_PLAN: CalibrationPlan = { bpm: 100, count: 16, countIn: 4 };

/**
 * Один проход калибровки для экрана: расписание щелчков, приём атак, живое промежуточное значение, итог.
 * Время — на той же шкале, на которой экран ставит щелчки и получает атаки (часы AudioContext).
 * Если щелчок слышен позже, чем поставлен (задержка вывода), её можно передать в start — доли сдвинутся.
 */
export class CalibrationSession {
  readonly plan: CalibrationPlan;
  /** Щелчки отсчёта (играть не надо), сек. */
  readonly countIn: number[];
  /** Доли, под которые играет человек, сек. */
  readonly beats: number[];
  /** Принятые атаки, сек. */
  readonly onsets: number[] = [];
  private readonly opts: Partial<OffsetOptions>;

  /**
   * @param start когда прозвучит первый щелчок отсчёта, сек
   */
  constructor(start: number, plan: Partial<CalibrationPlan> = {}, opts: Partial<OffsetOptions> = {}) {
    const p = (this.plan = { ...CALIBRATION_PLAN, ...plan });
    const step = 60 / p.bpm;
    this.countIn = metronomeBeats(start, p.bpm, p.countIn);
    this.beats = metronomeBeats(start + p.countIn * step, p.bpm, p.count);
    this.opts = opts;
  }

  /** Когда всё кончится (последняя доля плюс полдоли), сек. */
  get end(): number { return this.beats[this.beats.length - 1] + 30 / this.plan.bpm; }

  /** Все щелчки по порядку — для метронома. */
  get clicks(): { time: number; countIn: boolean }[] {
    return [...this.countIn.map((time) => ({ time, countIn: true })), ...this.beats.map((time) => ({ time, countIn: false }))];
  }

  /**
   * Пришла атака. Возвращает, к какой доле она ближе и на сколько мс разошлась (для точки на шкале),
   * или null, если она не рядом ни с одной долей (например, во время отсчёта).
   */
  push(onset: number): { beat: number; deltaMs: number } | null {
    this.onsets.push(onset);
    const step = 60 / this.plan.bpm;
    let bi = -1, bd = Infinity;
    for (let i = 0; i < this.beats.length; i++) { const d = Math.abs(onset - this.beats[i]); if (d < bd) { bd = d; bi = i; } }
    return bi >= 0 && bd <= 0.5 * step ? { beat: bi, deltaMs: (onset - this.beats[bi]) * 1000 } : null;
  }

  /** Промежуточная оценка по долям, которые уже прошли к моменту now (null — пока рано: меньше трёх ударов). */
  live(now: number): OffsetEstimate | null {
    const passed = this.beats.filter((b) => b <= now + 0.3);
    if (passed.length < 3 || this.onsets.length < 3) return null;
    const r = estimateOffset(passed, this.onsets, { ...this.opts, minUsed: 3 });
    return Number.isFinite(r.offsetMs) ? r : null;
  }

  /** Итог по всем долям. */
  result(): OffsetEstimate {
    return estimateOffset(this.beats, this.onsets, this.opts);
  }
}
