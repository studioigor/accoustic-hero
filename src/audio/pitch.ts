// Детектор высоты звука — ядро тюнера. Чистый TS без DOM: работает и в браузере, и в node-тестах.
//
// Метод — McLeod (MPM): нормированная автокорреляция NSDF, а не спектр FFT (на нижней ми спектр слишком грубый).
// FFT здесь только как быстрый способ посчитать автокорреляцию.
//
//   detectPitch(frame, sampleRate)  — один кадр → { hz, clarity } | null
//   PitchTracker                    — поток: кольцевой буфер, шаг ~11 мс, шумовой порог, защита от октав,
//                                     гистерезис смены ноты, сглаживание центов, удержание после затухания
//
// Два прохода на кадр:
//   1) грубо — MPM по всему спектру: какая это нота (все гармоники голосуют за период, даже если основной тон слабый);
//   2) точно — тот же NSDF, но по копии кадра без верхних гармоник (ФНЧ ~2,5 × f0) и только рядом с найденным периодом.
// Второй проход нужен из-за негармоничности струны: верхние обертоны звучат чуть выше кратных частот, и «общий»
// период по всем гармоникам завышает ноту (на стальной нижней ми — на 10–25 центов сразу после щипка).

import { freqToMidi, midiToFreq, nearestOpenString, noteName } from '../game/music';

// ───────────────────────────── опции одного кадра ─────────────────────────────

export interface PitchOptions {
  /** Нижняя граница поиска, Гц. Ниже E2 (82,4) с запасом: спущенную шестую струну тоже надо показать. */
  minHz: number;
  /** Верхняя граница поиска, Гц (E6 = 1318,5 с запасом). */
  maxHz: number;
  /**
   * Порог выбора пика MPM (k). Берём ПЕРВЫЙ пик NSDF не ниже k × самый высокий пик.
   * Меньше k — чаще хватаем обертон (октава вверх), больше — чаще субгармонику (октава вниз).
   */
  peakThreshold: number;
  /** Кадр с clarity (высота выбранного пика NSDF, 0…1) ниже этого — шум, ответа нет. */
  minClarity: number;
  /**
   * Точный проход: срез ФНЧ в долях основной частоты (2,5 → остаются 1-я и 2-я гармоники, 3-я ослаблена).
   * 0 — выключить (тогда частота берётся из грубого прохода и завышается обертонами).
   */
  refineHarmonics: number;
  /** Если на отфильтрованной копии пик NSDF ниже этого — точному проходу не верим, остаётся грубая оценка. */
  refineMinClarity: number;
}

export const PITCH_DEFAULTS: PitchOptions = {
  minHz: 70,
  maxHz: 1400,
  peakThreshold: 0.9,
  minClarity: 0.6,
  refineHarmonics: 2.5,
  refineMinClarity: 0.8,
};

export interface PitchResult { hz: number; clarity: number }

// ───────────────────────────── FFT ─────────────────────────────

/** Комплексное БПФ по основанию 2 с готовыми таблицами (на месте, прямое). */
class FFT {
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  constructor(readonly n: number) {
    const bits = Math.round(Math.log2(n));
    if (1 << bits !== n) throw new Error(`FFT: размер ${n} не степень двойки`);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
  }
  transform(re: Float64Array, im: Float64Array): void {
    const n = this.n, rev = this.rev, cos = this.cos, sin = this.sin;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (let size = 2, half = 1, step = n >> 1; size <= n; size <<= 1, half <<= 1, step >>= 1) {
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const wr = cos[k], wi = sin[k];
          const xr = re[l], xi = im[l];
          const tr = xr * wr + xi * wi;
          const ti = xi * wr - xr * wi;
          re[l] = re[j] - tr; im[l] = im[j] - ti;
          re[j] += tr; im[j] += ti;
        }
      }
    }
  }
}

// ───────────────────────────── NSDF ─────────────────────────────

const MAX_PEAKS = 64;

/**
 * Считает NSDF кадра, список её «ключевых максимумов» (по одному на каждый положительный горб)
 * и уточняет период по отфильтрованной копии. Буферы свои и переиспользуются: в горячем цикле ничего не выделяется.
 */
export class NsdfAnalyzer {
  /** NSDF по задержкам 0…maxLag (индекс — задержка в отсчётах). */
  nsdf: Float32Array = new Float32Array(0);
  /** Ключевые максимумы: задержка (уточнена параболой) и высота. */
  readonly peakLag = new Float64Array(MAX_PEAKS);
  readonly peakVal = new Float64Array(MAX_PEAKS);
  peakCount = 0;
  /** Самый высокий из ключевых максимумов. */
  peakMax = 0;
  /** Диапазон задержек последнего разбора. */
  minLag = 0;
  maxLag = 0;
  /** RMS последнего кадра (без постоянной составляющей). */
  rms = 0;

  private fft: FFT | null = null;
  private re: Float64Array = new Float64Array(0);
  private im: Float64Array = new Float64Array(0);
  private x: Float64Array = new Float64Array(0); // кадр без постоянной составляющей (может быть длиннее кадра: растём, но не пересоздаём)
  private y: Float64Array = new Float64Array(0); // он же после ФНЧ
  private size = 0;
  /** БПФ и его буферы по размерам: поток нот разбирает кадры разной длины, таблицы не пересчитываем. */
  private readonly plans = new Map<number, { fft: FFT; re: Float64Array; im: Float64Array }>();

  /** Грубый проход. После вызова заполнены nsdf, peak*, rms. */
  compute(frame: ArrayLike<number>, sampleRate: number, minHz: number, maxHz: number): void {
    const W = frame.length;
    // до периода самой низкой ноты, но чтобы на этой задержке в кадре перекрывалась хотя бы половина
    const maxLag = Math.min(Math.ceil(sampleRate / minHz) + 2, Math.floor(W / 2));
    const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
    this.minLag = minLag; this.maxLag = maxLag; this.size = W;
    let n = 1;
    while (n < W + maxLag + 1) n <<= 1;
    if (!this.fft || this.fft.n !== n) {
      let plan = this.plans.get(n);
      if (!plan) { plan = { fft: new FFT(n), re: new Float64Array(n), im: new Float64Array(n) }; this.plans.set(n, plan); }
      this.fft = plan.fft; this.re = plan.re; this.im = plan.im;
    }
    if (this.x.length < W) { this.x = new Float64Array(W); this.y = new Float64Array(W); }
    if (this.nsdf.length !== maxLag + 1) this.nsdf = new Float32Array(maxLag + 1);
    const re = this.re, im = this.im, x = this.x, nsdf = this.nsdf;

    // постоянную составляющую убираем: она поднимает всю NSDF и прячет пики
    let mean = 0;
    for (let i = 0; i < W; i++) mean += frame[i];
    mean /= W;
    let energy = 0;
    for (let i = 0; i < W; i++) { const v = frame[i] - mean; x[i] = v; re[i] = v; energy += v * v; }
    re.fill(0, W);
    im.fill(0);
    this.rms = Math.sqrt(energy / W);
    this.peakCount = 0; this.peakMax = 0;
    if (energy < 1e-12) { nsdf.fill(0); return; }

    // автокорреляция: БПФ → мощность → ещё одно БПФ (спектр мощности вещественный и чётный)
    this.fft.transform(re, im);
    for (let i = 0; i < n; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
    this.fft.transform(re, im);
    // re[τ] / n = r'(τ) = Σ x[j]·x[j+τ];   m'(τ) = Σ (x[j]² + x[j+τ]²) — вычитанием краёв
    const scale = 2 / n;
    let m = 2 * energy;
    nsdf[0] = 1;
    for (let tau = 1; tau <= maxLag; tau++) {
      const a = x[tau - 1], b = x[W - tau];
      m -= a * a + b * b;
      nsdf[tau] = m > 1e-12 ? (re[tau] * scale) / m : 0;
    }

    // ключевые максимумы: после первого спада ниже нуля — максимум каждого положительного горба
    let tau = 1;
    while (tau <= maxLag && nsdf[tau] > 0) tau++;
    let best = -1;
    for (; tau < maxLag; tau++) {
      const v = nsdf[tau];
      if (v > 0) {
        if (v >= nsdf[tau - 1] && v > nsdf[tau + 1] && (best < 0 || v > nsdf[best])) best = tau;
      } else if (best >= 0) {
        this.addPeak(best);
        best = -1;
      }
    }
    if (best >= 0) this.addPeak(best);
  }

  private addPeak(tau: number): void {
    if (tau < this.minLag || this.peakCount >= MAX_PEAKS) return;
    const nsdf = this.nsdf;
    const a = nsdf[tau - 1], b = nsdf[tau], c = nsdf[tau + 1];
    const d = a - 2 * b + c;
    const shift = d < 0 ? (0.5 * (a - c)) / d : 0;
    const val = b - 0.25 * (a - c) * shift;
    this.peakLag[this.peakCount] = tau + shift;
    this.peakVal[this.peakCount] = val;
    this.peakCount++;
    if (val > this.peakMax) this.peakMax = val;
  }

  /** Номер первого пика не ниже k × самый высокий (правило MPM) или −1. */
  pick(k: number): number {
    const thr = k * this.peakMax;
    for (let i = 0; i < this.peakCount; i++) if (this.peakVal[i] >= thr) return i;
    return -1;
  }

  /** Номер пика рядом с задержкой lag (± tol, доля) или −1. */
  peakNear(lag: number, tol = 0.03): number {
    let best = -1, bd = lag * tol;
    for (let i = 0; i < this.peakCount; i++) {
      const d = Math.abs(this.peakLag[i] - lag);
      if (d <= bd) { bd = d; best = i; }
    }
    return best;
  }

  /**
   * Точный проход: период рядом с lag по копии кадра без верхних гармоник.
   * Возвращает уточнённую задержку (или исходную, если низ спектра — один шум).
   */
  refine(sampleRate: number, lag: number, harmonics: number, minClarity: number): number {
    const W = this.size, x = this.x, y = this.y;
    if (harmonics <= 0 || lag < 3 || lag * 2.5 > W) return lag;
    // ФНЧ: два каскада биквада (4-й порядок), срез harmonics × f0
    const fc = Math.min((harmonics * sampleRate) / lag, sampleRate * 0.45);
    const w = (2 * Math.PI * fc) / sampleRate, al = Math.sin(w) / (2 * Math.SQRT1_2), cw = Math.cos(w);
    const b0 = (1 - cw) / 2 / (1 + al), b1 = (1 - cw) / (1 + al), a1 = (-2 * cw) / (1 + al), a2 = (1 - al) / (1 + al);
    let s1 = 0, s2 = 0, t1 = 0, t2 = 0, u1 = 0, u2 = 0, v1 = 0, v2 = 0;
    for (let i = 0; i < W; i++) {
      const p = x[i];
      const q = b0 * p + b1 * s1 + b0 * s2 - a1 * t1 - a2 * t2;
      s2 = s1; s1 = p; t2 = t1; t1 = q;
      const r = b0 * q + b1 * u1 + b0 * u2 - a1 * v1 - a2 * v2;
      u2 = u1; u1 = q; v2 = v1; v1 = r;
      y[i] = r;
    }
    // первый период пропускаем: там фильтр ещё «разгоняется»
    const skip = Math.min(Math.ceil(lag), W >> 2);
    const nsdfAt = (L: number): number => {
      let a = 0, m = 0;
      for (let i = skip, j = skip + L; j < W; i++, j++) { const p = y[i], q = y[j]; a += p * q; m += p * p + q * q; }
      return m > 1e-18 ? (2 * a) / m : 0;
    };
    const lo = lag * 0.96, hi = lag * 1.04;
    // сначала широкая парабола (± 2 % периода) — попасть в окрестность вершины…
    let c = Math.round(lag);
    const d = Math.max(1, Math.round(lag * 0.02));
    let fm = nsdfAt(c - d), f0 = nsdfAt(c), fp = nsdfAt(c + d);
    if (d > 1) {
      const dd = fm - 2 * f0 + fp;
      let v = dd < 0 ? c + (0.5 * (fm - fp) * d) / dd : c;
      if (v < lo) v = lo; else if (v > hi) v = hi;
      c = Math.round(v);
      fm = nsdfAt(c - 1); f0 = nsdfAt(c); fp = nsdfAt(c + 1);
    }
    // …потом точная по соседним отсчётам, при нужде сдвигаясь к максимуму
    for (let it = 0; it < 4 && (fm > f0 || fp > f0); it++) {
      if (fm > fp) { c--; fp = f0; f0 = fm; fm = nsdfAt(c - 1); } else { c++; fm = f0; f0 = fp; fp = nsdfAt(c + 1); }
    }
    const dd = fm - 2 * f0 + fp;
    if (!(dd < 0) || fm > f0 || fp > f0) return lag;
    const shift = (0.5 * (fm - fp)) / dd;
    const out = c + shift;
    const val = f0 - 0.25 * (fm - fp) * shift;
    if (val < minClarity || out < lo || out > hi) return lag;
    return out;
  }
}

let sharedAnalyzer: NsdfAnalyzer | null = null;

/**
 * Высота звука одного кадра методом McLeod. Кадр — 2048–4096 отсчётов (нужно ≥ 2–3 периода нижней ноты).
 * Возвращает null, если в кадре нет ясного тона.
 */
export function detectPitch(frame: Float32Array, sampleRate: number, opts: Partial<PitchOptions> = {}): PitchResult | null {
  const o = { ...PITCH_DEFAULTS, ...opts };
  const an = (sharedAnalyzer ??= new NsdfAnalyzer());
  an.compute(frame, sampleRate, o.minHz, o.maxHz);
  const i = an.pick(o.peakThreshold);
  if (i < 0) return null;
  const clarity = Math.min(1, an.peakVal[i]);
  if (clarity < o.minClarity) return null;
  const lag = an.refine(sampleRate, an.peakLag[i], o.refineHarmonics, o.refineMinClarity);
  return { hz: sampleRate / lag, clarity };
}

// ───────────────────────────── поток: трекер тюнера ─────────────────────────────

/** Все пороги трекера — в одном месте. */
export interface TrackerOptions extends PitchOptions {
  /** Длина окна анализа, мс. 64 мс — это 5 периодов нижней ми: хватает и на точность, и на скорость. */
  windowMs: number;
  /** Шаг анализа, мс (сколько раз в секунду обновляется показание: 11 мс ≈ 90 раз). */
  hopMs: number;
  /**
   * Шумовой порог: кадр тише этого RMS (0…1 от полной шкалы) — тишина. 0,001 = −60 дБ.
   * Порог нарочно низкий, чтобы работал и тихий микрофон; от шума комнаты защищает не он, а clarity
   * (у шума она 0,1–0,3, у струны 0,9+).
   */
  minRms: number;
  /** Чтобы нота ПОЯВИЛАСЬ, clarity должна быть не ниже этого… */
  clarityOn: number;
  /** …а чтобы УДЕРЖАЛАСЬ — не ниже этого (ниже — кадр считается пустым). */
  clarityOff: number;
  /**
   * Защита от октавы ВНИЗ: если MPM выбрал пик ниже текущей ноты (субгармоника, призвук корпуса или соседней струны),
   * но пик текущей ноты ещё не ниже stickRatio × самый высокий — остаёмся на текущей ноте.
   */
  stickRatio: number;
  /**
   * Защита от октавы ВВЕРХ: пик выше текущей ноты (обертон) принимается только если он почти так же высок,
   * как пик текущей ноты (не ниже upRatio × её пик). У настоящей новой ноты так и есть, у обертона — нет.
   */
  upRatio: number;
  /** Сколько кадров подряд должны назвать одну ноту, чтобы она появилась из тишины. */
  acquireFrames: number;
  /** Сколько кадров подряд должны назвать ДРУГУЮ ноту, чтобы сменить текущую без новой атаки. */
  switchFrames: number;
  /** То же сразу после атаки (щипка) — тут смена ноты ожидаема, хватит меньшего. */
  attackSwitchFrames: number;
  /** Атака: громкость свежего куска выросла во столько раз против недавнего минимума (2 = +6 дБ). */
  attackRatio: number;
  /** Сколько мс после атаки действует быстрая смена ноты и не действует «прилипание» к прошлой. */
  attackMemoryMs: number;
  /** Нота не меняется на соседнюю, пока отклонение не превысит столько центов (50 = без запаса, прыгала бы на границе). */
  noteHysteresisCents: number;
  /** Сглаживание центов: медиана по стольким последним кадрам… */
  medianFrames: number;
  /** …и экспонента поверх (1 — без неё, меньше — плавнее, но стрелка отстаёт). */
  smoothing: number;
  /** Сколько мс держать последнюю ноту на экране после того, как звук затух. */
  holdMs: number;
  /** «Уверенно»: нота держится столько кадров подряд… */
  stableFrames: number;
  /** …и за это время показание гуляло не больше чем на столько центов. */
  stableSpreadCents: number;
  /** Сколько пустых или несогласных кадров подряд прощаем, не снимая «уверенно». */
  stableMissFrames: number;
  /**
   * Стук по корпусу — тоже короткий «тон», но гаснет за десятки мс. Если громкость падает быстрее этого (дБ/с),
   * новую ноту не берём и «уверенно» не ставим. Струна гаснет на порядок медленнее.
   */
  maxDecayDbPerSec: number;
}

export const TRACKER_DEFAULTS: TrackerOptions = {
  ...PITCH_DEFAULTS,
  windowMs: 64,
  hopMs: 11,
  minRms: 0.001,
  clarityOn: 0.8,
  clarityOff: 0.6,
  stickRatio: 0.7,
  upRatio: 0.96,
  acquireFrames: 2,
  switchFrames: 5,
  attackSwitchFrames: 2,
  attackRatio: 2,
  attackMemoryMs: 120,
  noteHysteresisCents: 60,
  medianFrames: 5,
  smoothing: 0.6,
  holdMs: 300,
  stableFrames: 6,
  stableSpreadCents: 15,
  stableMissFrames: 2,
  maxDecayDbPerSec: 150,
};

/** Показание тюнера. */
export interface TunerReading {
  /** Частота, Гц (сглаженная) или null, если ноты нет. */
  hz: number | null;
  /** Ближайшая нота (MIDI). */
  midi: number | null;
  /** Её имя: «E2», «C#4». */
  name: string | null;
  /** Отклонение от этой ноты в центах (+ — выше). */
  cents: number | null;
  /** Насколько звук похож на чистый тон, 0…1 (высота пика NSDF последнего кадра). */
  clarity: number;
  /** Громкость последнего кадра, RMS 0…1. */
  rms: number;
  /** Нота держится уверенно. */
  stable: boolean;
  /** Ближайшая открытая струна и отклонение от неё. */
  string: { string: number; label: string; midi: number; cents: number } | null;
}

/** Что тюнер «видел» в последнем кадре — для отрисовки. Буферы внутренние: не менять, читать сразу. */
export interface PitchDebug {
  frame: Float32Array;
  nsdf: Float32Array;
  /** Задержка выбранного пика, отсчёты (дробная) или null. */
  peakLag: number | null;
  sampleRate: number;
}

const EMPTY: TunerReading = { hz: null, midi: null, name: null, cents: null, clarity: 0, rms: 0, stable: false, string: null };
const RMS_HISTORY = 8;

export class PitchTracker {
  readonly sampleRate: number;
  readonly opts: TrackerOptions;
  /** Длина окна анализа, отсчёты. */
  readonly frameSize: number;
  /** Шаг анализа, отсчёты. */
  readonly hopSize: number;

  private readonly ring: Float32Array;
  private readonly frame: Float32Array;
  private readonly analyzer = new NsdfAnalyzer();
  private writePos = 0;
  private sinceHop = 0;
  private seen = 0;
  private frames = 0;
  private reading: TunerReading = EMPTY;
  private lastLag: number | null = null;

  // состояние ноты
  private note: number | null = null;       // текущая нота, MIDI
  private centsSmooth = 0;                  // сглаженное отклонение от неё
  private readonly hist: Float64Array;      // последние отклонения (центы) для медианы
  private histLen = 0;
  private histPos = 0;
  private readonly sortBuf: Float64Array;
  private pendingNote: number | null = null; // кандидат на смену
  private pendingCount = 0;
  private pendingStart = 0;                 // отсчёт конца первого кадра, назвавшего кандидата
  private noteStart = 0;                    // то же для текущей ноты
  private readonly pendingHz: Float64Array;
  private goodRun = 0;                      // кадров подряд на текущей ноте
  private missRun = 0;                      // пустых / несогласных подряд
  private silentMs = 0;                     // сколько мс подряд нет подтверждения ноты
  private sinceAttackMs = Infinity;
  private wasStable = false;                // текущая нота хоть раз была «уверенной»
  private readonly shortRms = new Float64Array(RMS_HISTORY); // громкость свежих кусков (по шагу)

  constructor(sampleRate: number, opts: Partial<TrackerOptions> = {}) {
    this.sampleRate = sampleRate;
    this.opts = { ...TRACKER_DEFAULTS, ...opts };
    this.frameSize = Math.max(256, Math.round((sampleRate * this.opts.windowMs) / 1000));
    this.hopSize = Math.max(32, Math.round((sampleRate * this.opts.hopMs) / 1000));
    this.ring = new Float32Array(this.frameSize);
    this.frame = new Float32Array(this.frameSize);
    const m = Math.max(1, this.opts.medianFrames | 0);
    this.hist = new Float64Array(m);
    this.sortBuf = new Float64Array(m);
    this.pendingHz = new Float64Array(Math.max(this.opts.switchFrames, this.opts.acquireFrames, this.opts.attackSwitchFrames, 1));
  }

  /** Сколько отсчётов принято с начала потока. */
  get samplesSeen(): number { return this.seen; }
  /** Сколько кадров разобрано. */
  get framesAnalyzed(): number { return this.frames; }
  /** Шаг анализа в секундах. */
  get hopSec(): number { return this.hopSize / this.sampleRate; }
  /**
   * Номер отсчёта, которым кончался первый кадр, назвавший текущую ноту (до того, как она появилась в показании).
   * По нему поток нот оценивает, когда началась нота, сыгранная без атаки.
   */
  get noteStartSample(): number { return this.noteStart; }

  /**
   * Принять кусок звука любой длины. Разбор идёт ровно через каждые hopSize отсчётов (хоть посреди куска).
   * onFrame вызывается после каждого разбора: показание и номер отсчёта (от начала потока), которым кончается кадр.
   * Возвращает число разобранных кадров.
   */
  push(samples: Float32Array, onFrame?: (r: TunerReading, endSample: number) => void): number {
    const ring = this.ring, W = this.frameSize, hop = this.hopSize;
    let i = 0, done = 0;
    const n = samples.length;
    while (i < n) {
      const take = Math.min(n - i, hop - this.sinceHop);
      let pos = this.writePos;
      for (let k = 0; k < take; k++) { ring[pos++] = samples[i + k]; if (pos === W) pos = 0; }
      this.writePos = pos;
      i += take; this.sinceHop += take; this.seen += take;
      if (this.sinceHop >= hop) {
        this.sinceHop = 0;
        this.analyze();
        done++;
        if (onFrame) onFrame(this.reading, this.seen);
      }
    }
    return done;
  }

  /** Последнее показание. Между разборами — один и тот же объект. */
  read(): TunerReading { return this.reading; }

  /** Что тюнер «видел» в последнем кадре: сам кадр, его NSDF и выбранный пик. */
  get debug(): PitchDebug {
    return { frame: this.frame, nsdf: this.analyzer.nsdf, peakLag: this.lastLag, sampleRate: this.sampleRate };
  }

  /** Забыть всё (например, при смене устройства входа). */
  reset(): void {
    this.ring.fill(0); this.frame.fill(0);
    this.writePos = 0; this.sinceHop = 0;
    this.note = null; this.histLen = 0; this.histPos = 0; this.pendingNote = null; this.pendingCount = 0;
    this.goodRun = 0; this.missRun = 0; this.silentMs = 0; this.sinceAttackMs = Infinity;
    this.shortRms.fill(0); this.wasStable = false;
    this.reading = EMPTY; this.lastLag = null;
  }

  // ── один кадр ──
  private analyze(): void {
    const o = this.opts, W = this.frameSize, hop = this.hopSize, sr = this.sampleRate, an = this.analyzer;
    const hopMs = (hop / sr) * 1000;
    // кольцо → линейный кадр (старые отсчёты в начале)
    const frame = this.frame, ring = this.ring;
    const tail = W - this.writePos;
    frame.set(ring.subarray(this.writePos), 0);
    frame.set(ring.subarray(0, this.writePos), tail);
    this.frames++;

    // громкость свежего куска → атака
    let e = 0;
    for (let i = W - hop; i < W; i++) e += frame[i] * frame[i];
    const fresh = Math.sqrt(e / hop);
    const sh = this.shortRms;
    let floor = Math.min(sh[0], sh[1], sh[2]);
    if (floor < o.minRms * 0.5) floor = o.minRms * 0.5;
    const attack = fresh >= o.attackRatio * floor && fresh >= o.minRms * 2;
    for (let i = RMS_HISTORY - 1; i > 0; i--) sh[i] = sh[i - 1];
    sh[0] = fresh;
    this.sinceAttackMs = attack ? 0 : this.sinceAttackMs + hopMs;
    const recentAttack = this.sinceAttackMs <= o.attackMemoryMs;

    // скорость затухания: два свежих куска против двух таких же четырьмя шагами раньше
    const recent = sh[0] + sh[1], older = sh[4] + sh[5];
    const decayDb = recent > 1e-9 && older > 1e-9 ? (20 * Math.log10(older / recent)) / ((4 * hop) / sr) : 0;
    const collapsing = decayDb > o.maxDecayDbPerSec;

    an.compute(frame, sr, o.minHz, o.maxHz);
    const rms = an.rms;

    // выбор пика: правило MPM + память о текущей ноте
    let pk = rms >= o.minRms ? an.pick(o.peakThreshold) : -1;
    if (pk >= 0 && this.note !== null && !recentAttack) {
      const curLag = sr / (midiToFreq(this.note) * Math.pow(2, this.centsSmooth / 1200));
      const cur = an.peakNear(curLag);
      if (cur >= 0 && cur !== pk) {
        if (an.peakLag[pk] > an.peakLag[cur]) {
          // кандидат НИЖЕ текущей ноты: субгармоника или чужой призвук — держимся, пока свой пик заметен
          if (an.peakVal[cur] >= o.stickRatio * an.peakMax) pk = cur;
        } else if (an.peakVal[pk] < o.upRatio * an.peakVal[cur]) {
          // кандидат ВЫШЕ и заметно слабее пика текущей ноты: это её обертон
          pk = cur;
        }
      }
    }
    // в тишине (ниже шумового порога) «ясность» не показываем: там нечего оценивать
    const clarity = rms < o.minRms ? 0 : Math.min(1, pk >= 0 ? an.peakVal[pk] : an.peakMax);
    const need = this.note === null ? o.clarityOn : o.clarityOff;
    let hz: number | null = null;
    if (pk >= 0 && clarity >= need) {
      const lag = an.refine(sr, an.peakLag[pk], o.refineHarmonics, o.refineMinClarity);
      hz = sr / lag;
      this.lastLag = lag;
    } else {
      this.lastLag = null;
    }

    // ── решение о ноте ──
    let agreed = false;
    if (hz !== null) {
      const m = freqToMidi(hz);
      if (this.note !== null && Math.abs(m - this.note) * 100 <= o.noteHysteresisCents) {
        agreed = true;
        this.pushCents((m - this.note) * 100);
        this.pendingNote = null; this.pendingCount = 0;
      } else if (clarity < o.clarityOn) {
        // другая нота, но неясная: на смену не годится (clarityOff хватает только чтобы держать свою)
        this.pendingNote = null; this.pendingCount = 0;
      } else {
        const cand = Math.round(m);
        if (cand === this.pendingNote) {
          if (this.pendingCount < this.pendingHz.length) this.pendingHz[this.pendingCount] = hz;
          this.pendingCount++;
        } else {
          this.pendingNote = cand; this.pendingCount = 1; this.pendingHz[0] = hz; this.pendingStart = this.seen;
        }
        const needFrames = this.note === null ? o.acquireFrames : recentAttack ? o.attackSwitchFrames : o.switchFrames;
        // затухающий стук нотой не считаем: пока громкость рушится, новую ноту не берём
        if (this.pendingCount >= needFrames && !collapsing) {
          // новая нота: сглаживание начинается с кадров, которые её подтвердили
          this.note = cand; this.noteStart = this.pendingStart;
          this.histLen = 0; this.histPos = 0;
          const k = Math.min(this.pendingCount, this.pendingHz.length);
          for (let i = 0; i < k; i++) this.pushCents((freqToMidi(this.pendingHz[i]) - cand) * 100, i === 0);
          this.pendingNote = null; this.pendingCount = 0;
          this.goodRun = 0; this.wasStable = false;
          agreed = true;
        }
      }
    } else {
      this.pendingNote = null; this.pendingCount = 0;
    }

    if (agreed) {
      this.goodRun++; this.missRun = 0; this.silentMs = 0;
    } else {
      this.missRun++;
      this.silentMs += hopMs;
      if (this.missRun > o.stableMissFrames) this.goodRun = 0;
      // удержание после затухания — только для ноты, которая успела стать «уверенной»; случайный всплеск гаснет сразу
      const hold = this.wasStable ? o.holdMs : o.stableMissFrames * hopMs;
      if (this.note !== null && this.silentMs > hold) {
        this.note = null; this.histLen = 0; this.histPos = 0; this.goodRun = 0; this.wasStable = false;
      }
    }

    if (this.note === null) {
      this.reading = { hz: null, midi: null, name: null, cents: null, clarity, rms, stable: false, string: null };
      return;
    }
    const outHz = midiToFreq(this.note) * Math.pow(2, this.centsSmooth / 1200);
    const stable = this.goodRun >= o.stableFrames && !collapsing && this.spread() <= o.stableSpreadCents;
    if (stable) this.wasStable = true;
    this.reading = {
      hz: outHz, midi: this.note, name: noteName(this.note), cents: this.centsSmooth,
      clarity, rms, stable, string: nearestOpenString(outHz),
    };
  }

  /** Новое отклонение в историю → медиана → экспонента. */
  private pushCents(c: number, restart = false): void {
    const h = this.hist, n = h.length;
    h[this.histPos] = c;
    this.histPos = (this.histPos + 1) % n;
    if (this.histLen < n) this.histLen++;
    const s = this.sortBuf, len = this.histLen;
    for (let i = 0; i < len; i++) s[i] = h[i];
    // вставками: массив из пяти чисел
    for (let i = 1; i < len; i++) { const v = s[i]; let j = i - 1; while (j >= 0 && s[j] > v) { s[j + 1] = s[j]; j--; } s[j + 1] = v; }
    const med = len & 1 ? s[len >> 1] : 0.5 * (s[(len >> 1) - 1] + s[len >> 1]);
    if (restart || len === 1) this.centsSmooth = med;
    else this.centsSmooth += this.opts.smoothing * (med - this.centsSmooth);
  }

  /** Разброс последних отклонений, центы. */
  private spread(): number {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < this.histLen; i++) { const v = this.hist[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    return this.histLen ? hi - lo : Infinity;
  }
}
