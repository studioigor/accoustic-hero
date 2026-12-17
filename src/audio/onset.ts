// Детектор атаки. Для проверки попадания нужно точно определить момент начала ноты.
// Чистый TS без DOM: работает и в браузере, и в node-тестах.
//
// Как слышит:
//   вход → четыре полосы:
//     0 «вся»        55 Гц … 2 кГц   — основной тон нижних струн;
//     1 «без гула»   250 Гц … 2 кГц  — гул корпуса (~100 и ~200 Гц) срезан;
//     2 «обертоны»   400 Гц … 2 кГц  — только обертоны;
//     3 «щелчок»     выше 3 кГц      — щелчок медиатора или ногтя: у звенящей струны там почти пусто,
//                                      а каждый новый щипок — всплеск на 20–40 дБ.
//   В каждой полосе — огибающая с шагом 32 отсчёта (0,7 мс). Атака = энергия последних 3 мс выросла на riseDb
//   против МАКСИМУМА за предыдущие 25 мс (а не против среднего: у нижней ми энергия и так пульсирует раз в 12 мс).
//   Берём самый большой скачок по полосам: новая нота поверх ещё звенящей старой почти не меняет общую
//   громкость (на гамме 150 BPM — всего 3–9 дБ), зато щелчок в верхней полосе виден всегда.
//   Полосы 0–2 (до 2 кГц) потом отдаются детектору высоты; полоса 3 нужна только для атаки.
//
// Время атаки считается не по моменту срабатывания, а по самой огибающей: первый шаг, где она поднялась
// до 10 % (−10 дБ) от пика этой атаки, с интерполяцией внутри шага. Поэтому точность — доли миллисекунды шага,
// а не 11 мс кадра, и не зависит от того, на каком фоне прозвучала нота.
//
// Атаки бывают сильные (скачок ≥ riseDb) и слабые (≥ weakRiseDb): слабую поток нот засчитает, только если
// после неё зазвучала ДРУГАЯ нота — иначе это шорох пальцев на той же струне.

// ───────────────────────────── опции ─────────────────────────────

export interface OnsetOptions {
  /** Шаг огибающей, отсчёты. 32 = 0,73 мс при 44,1 кГц: это и есть точность времени атаки. */
  envStep: number;
  /** «Сейчас»: энергия за столько последних мс… */
  fastMs: number;
  /** …сравнивается с максимумом за столько мс до этого (25 мс = два периода нижней ми: её собственные толчки не считаются атакой)… */
  refMs: number;
  /** …с таким зазором между ними (мс): медленная атака (палец, нейлон) не должна попадать в «до этого». */
  gapMs: number;
  /** Порог сильной атаки: на сколько дБ выросла энергия. Щипок из тишины даёт 15–40 дБ. */
  riseDb: number;
  /**
   * Порог слабой атаки, дБ: нота поверх ещё звенящей предыдущей (легато, быстрая гамма) даёт всего 5–9 дБ.
   * Слабая атака становится нотой, только если высота после неё сменилась.
   */
  weakRiseDb: number;
  /**
   * Абсолютный пол, RMS (0…1): тише этого «ростом» не считается ничего (иначе в тишине атакой станет любой шорох).
   * 0,0007 ≈ −63 дБ: нота с тихого микрофона (−40 дБ) проходит с запасом.
   */
  floorRms: number;
  /** После срабатывания столько мс следим за пиком атаки (и только потом сообщаем о ней: уже с силой и точным временем). */
  peakMs: number;
  /** Время атаки — где огибающая поднялась до этой доли пика по энергии (0,1 = −10 дБ). */
  startFraction: number;
  /**
   * Новая атака — когда скачок после предыдущей улёгся, но не раньше чем через столько мс (15 мс — период нижней ми
   * с запасом: её основной тон набирает силу целый период, и без этой паузы он выглядел бы второй атакой)…
   */
  rearmMs: number;
  /** …либо сразу, если она сильнее предыдущей на столько дБ (шорох пальца, а за ним щипок). */
  upgradeDb: number;
  /** Срез снизу, Гц: гул сети, топот, постоянная составляющая. */
  highpassHz: number;
  /** Срез сверху для полос высоты, Гц: выше — скрип пальцев по обмотке и шипение, нотам они не нужны. */
  lowpassHz: number;
  /** Нижние границы полос 1 и 2, Гц (см. шапку файла). */
  bandHz: [number, number];
  /** Нижняя граница полосы «щелчок», Гц. */
  clickHz: number;
  /** Сколько мс звука хранить в кольцевых буферах: детектору высоты — до ~70 мс после атаки, поиску начала ноты без атаки — до 250 мс. */
  historyMs: number;
}

export const ONSET_DEFAULTS: OnsetOptions = {
  envStep: 32,
  fastMs: 3,
  refMs: 25,
  gapMs: 2,
  riseDb: 9,
  weakRiseDb: 5,
  floorRms: 0.0007,
  peakMs: 5,
  startFraction: 0.1,
  rearmMs: 15,
  upgradeDb: 6,
  highpassHz: 55,
  lowpassHz: 2000,
  bandHz: [250, 400],
  clickHz: 3000,
  historyMs: 300,
};

/** Найденная атака. */
export interface Onset {
  /** Момент атаки: номер отсчёта от начала потока (дробный). */
  sample: number;
  /** Он же в секундах. */
  time: number;
  /** Сила: на сколько дБ выросла энергия (максимум по полосам за время атаки). */
  strength: number;
  /** В какой полосе скачок был самым большим: 0 — вся, 1 — без гула, 2 — обертоны, 3 — щелчок. */
  band: number;
  /** Сильная атака (скачок ≥ riseDb) или слабая (только ≥ weakRiseDb). */
  strong: boolean;
  /** Скачок в полосах самой ноты (0–2, до 2 кГц), дБ: у шороха пальцев он почти нулевой, весь всплеск — в «щелчке». */
  bodyStrength: number;
  /** Номер отсчёта, на котором атака сработала (всегда позже sample). */
  triggerSample: number;
  /** Номер отсчёта, на котором о ней сообщили (triggerSample + peakMs). */
  reportSample: number;
}

/** Полосы, которые хранятся и отдаются детектору высоты. */
export const ONSET_BANDS = 3;
/** Полосы огибающей (ещё «щелчок»). */
const ENV_BANDS = 4;

// ───────────────────────────── фильтр ─────────────────────────────

/** Биквад (транспонированная форма II). */
class Biquad {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  private z1 = 0; private z2 = 0;
  static lowpass(sr: number, fc: number, q = Math.SQRT1_2): Biquad {
    const f = new Biquad();
    const w = (2 * Math.PI * Math.min(fc, sr * 0.45)) / sr, al = Math.sin(w) / (2 * q), cw = Math.cos(w), a0 = 1 + al;
    f.b0 = (1 - cw) / 2 / a0; f.b1 = (1 - cw) / a0; f.b2 = f.b0; f.a1 = (-2 * cw) / a0; f.a2 = (1 - al) / a0;
    return f;
  }
  static highpass(sr: number, fc: number, q = Math.SQRT1_2): Biquad {
    const f = new Biquad();
    const w = (2 * Math.PI * Math.min(fc, sr * 0.45)) / sr, al = Math.sin(w) / (2 * q), cw = Math.cos(w), a0 = 1 + al;
    f.b0 = (1 + cw) / 2 / a0; f.b1 = -(1 + cw) / a0; f.b2 = f.b0; f.a1 = (-2 * cw) / a0; f.a2 = (1 - al) / a0;
    return f;
  }
  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
  reset(): void { this.z1 = 0; this.z2 = 0; }
}

// Баттерворт 4-го порядка = два биквада с такими добротностями
const Q4A = 0.5411961, Q4B = 1.3065630;

// ───────────────────────────── детектор ─────────────────────────────

export class OnsetDetector {
  readonly sampleRate: number;
  readonly opts: OnsetOptions;
  /** Шаг огибающей, отсчёты. */
  readonly step: number;

  // фильтры
  private readonly hp: Biquad;
  private readonly lp: [Biquad, Biquad];
  private readonly hpBand: [Biquad, Biquad][];
  private readonly hpClick: [Biquad, Biquad];

  // звук по полосам (кольца, индекс — номер отсчёта & mask)
  private readonly ringSize: number;
  private readonly mask: number;
  private readonly sig: Float32Array[] = [];
  private pos = 0; // сколько отсчётов принято

  // огибающие по полосам (кольца, индекс — номер шага & envMask)
  private readonly envSize: number;
  private readonly envMask: number;
  private readonly env: Float64Array[] = [];   // энергия шага
  private readonly fast: Float64Array[] = [];  // средняя за fastMs, кончая этим шагом
  private readonly rise: Float32Array;         // скачок, дБ (максимум по полосам)
  private readonly acc = new Float64Array(ENV_BANDS);
  private fill = 0;
  private steps = 0; // сколько шагов огибающей готово

  private readonly nFast: number;
  private readonly nGap: number;
  private readonly nRef: number;
  private readonly nPeak: number;
  private readonly nRearm: number;
  private readonly floorE: Float64Array; // пол по энергии для каждой полосы
  private readonly thrRatio: number;     // riseDb как отношение энергий
  private readonly weakDb: number;

  // состояние срабатывания
  private armed = true;
  private trigStep = -1;       // шаг срабатывания (пока следим за пиком), иначе −1
  private trigBand = 0;
  private trigRise = 0;
  private trigBody = 0;
  private readonly trigLevel = new Float64Array(ENV_BANDS); // порог по энергии в момент срабатывания, по полосам
  private lastTrigStep = -1e9;
  private lastPeakRise = 0;

  // для графика «что слышит детектор»: самый большой скачок с прошлого чтения
  private viewRise = -Infinity;
  private viewEnv = 0;
  private viewThr = 0;

  constructor(sampleRate: number, opts: Partial<OnsetOptions> = {}) {
    this.sampleRate = sampleRate;
    const o = (this.opts = { ...ONSET_DEFAULTS, ...opts });
    this.step = Math.max(8, Math.round(o.envStep));
    const stepMs = (this.step / sampleRate) * 1000;
    this.nFast = Math.max(1, Math.round(o.fastMs / stepMs));
    this.nGap = Math.max(0, Math.round(o.gapMs / stepMs));
    this.nRef = Math.max(2, Math.round(o.refMs / stepMs));
    this.nPeak = Math.max(1, Math.round(o.peakMs / stepMs));
    this.nRearm = Math.max(1, Math.round(o.rearmMs / stepMs));
    this.thrRatio = Math.pow(10, o.riseDb / 10);

    let size = 1;
    while (size < (sampleRate * o.historyMs) / 1000) size <<= 1;
    this.ringSize = size; this.mask = size - 1;
    let es = 1;
    while (es < size / this.step + this.nRef + this.nFast + this.nGap + 8) es <<= 1;
    this.envSize = es; this.envMask = es - 1;
    for (let b = 0; b < ONSET_BANDS; b++) this.sig.push(new Float32Array(size));
    for (let b = 0; b < ENV_BANDS; b++) {
      this.env.push(new Float64Array(es));
      this.fast.push(new Float64Array(es));
    }
    this.rise = new Float32Array(es);

    this.hp = Biquad.highpass(sampleRate, o.highpassHz);
    this.lp = [Biquad.lowpass(sampleRate, o.lowpassHz, Q4A), Biquad.lowpass(sampleRate, o.lowpassHz, Q4B)];
    this.hpBand = o.bandHz.map((fc) => [Biquad.highpass(sampleRate, fc, Q4A), Biquad.highpass(sampleRate, fc, Q4B)] as [Biquad, Biquad]);
    this.hpClick = [Biquad.highpass(sampleRate, o.clickHz, Q4A), Biquad.highpass(sampleRate, o.clickHz, Q4B)];
    // в верхних полосах нота тише (там только обертоны) — и пол ниже
    const f2 = o.floorRms * o.floorRms;
    this.floorE = Float64Array.from([f2, f2 * 0.25, f2 * 0.25, f2 * 0.08]);
    this.weakDb = Math.min(o.weakRiseDb, o.riseDb);
  }

  /** Сколько отсчётов принято с начала потока. */
  get samplesSeen(): number { return this.pos; }
  /** Сколько мс звука лежит в буферах. */
  get historySamples(): number { return this.ringSize; }

  reset(): void {
    for (let b = 0; b < ONSET_BANDS; b++) this.sig[b].fill(0);
    for (let b = 0; b < ENV_BANDS; b++) { this.env[b].fill(0); this.fast[b].fill(0); }
    this.rise.fill(0); this.acc.fill(0);
    this.pos = 0; this.fill = 0; this.steps = 0;
    this.hp.reset(); this.lp[0].reset(); this.lp[1].reset();
    for (const f of this.hpBand) { f[0].reset(); f[1].reset(); }
    this.hpClick[0].reset(); this.hpClick[1].reset();
    this.armed = true; this.trigStep = -1; this.lastTrigStep = -1e9;
    this.viewRise = -Infinity; this.viewEnv = 0; this.viewThr = 0;
  }

  /**
   * Принять отсчёты samples[from … to). Найденные атаки приходят в onOnset (с задержкой peakMs после срабатывания).
   */
  process(samples: ArrayLike<number>, from: number, to: number, onOnset?: (o: Onset) => void): void {
    const s0 = this.sig[0], s1 = this.sig[1], s2 = this.sig[2], mask = this.mask, acc = this.acc, step = this.step;
    const hp = this.hp, lpA = this.lp[0], lpB = this.lp[1];
    const mA = this.hpBand[0][0], mB = this.hpBand[0][1], hA = this.hpBand[1][0], hB = this.hpBand[1][1];
    const cA = this.hpClick[0], cB = this.hpClick[1];
    let pos = this.pos, fill = this.fill;
    for (let i = from; i < to; i++) {
      const x = hp.process(samples[i]);
      const v = lpB.process(lpA.process(x));
      const m = mB.process(mA.process(v));
      const h = hB.process(hA.process(v));
      const c = cB.process(cA.process(x));
      const p = pos & mask;
      s0[p] = v; s1[p] = m; s2[p] = h;
      acc[0] += v * v; acc[1] += m * m; acc[2] += h * h; acc[3] += c * c;
      pos++;
      if (++fill === step) {
        fill = 0;
        this.pos = pos;
        this.endStep(onOnset);
      }
    }
    this.pos = pos; this.fill = fill;
  }

  /** Конец шага огибающей: обновить кольца, проверить скачок. */
  private endStep(onOnset?: (o: Onset) => void): void {
    const k = this.steps, em = this.envMask, nFast = this.nFast;
    let bestRise = -Infinity, bestBand = 0, bestEnv = 0, bestThr = 0, bodyRise = -Infinity;
    for (let b = 0; b < ENV_BANDS; b++) {
      const env = this.env[b], fast = this.fast[b];
      const e = this.acc[b] / this.step;
      this.acc[b] = 0;
      env[k & em] = e;
      // средняя за fastMs
      let f = 0;
      for (let j = 0; j < nFast; j++) f += env[(k - j) & em];
      f /= nFast;
      fast[k & em] = f;
      // максимум «до этого»
      let ref = 0;
      const j1 = k - nFast - this.nGap, j0 = j1 - this.nRef + 1;
      for (let j = j0; j <= j1; j++) { const r = fast[j & em]; if (r > ref) ref = r; }
      const fl = this.floorE[b];
      const r = 10 * Math.log10((f + fl) / (ref + fl));
      if (r > bestRise) { bestRise = r; bestBand = b; bestEnv = f; bestThr = (ref + fl) * this.thrRatio; }
      if (b < ONSET_BANDS && r > bodyRise) bodyRise = r;
      if (this.trigStep < 0) this.trigLevel[b] = (ref + fl) * this.thrRatio;
    }
    this.rise[k & em] = bestRise;
    if (bestRise > this.viewRise) { this.viewRise = bestRise; this.viewEnv = Math.sqrt(bestEnv); this.viewThr = Math.sqrt(bestThr); }
    this.steps = k + 1;

    if (this.trigStep >= 0) {
      // следим за пиком атаки
      if (bestRise > this.trigRise) { this.trigRise = bestRise; this.trigBand = bestBand; }
      if (bodyRise > this.trigBody) this.trigBody = bodyRise;
      if (k - this.trigStep >= this.nPeak) { this.report(onOnset); this.trigStep = -1; this.lastPeakRise = this.trigRise; }
      return;
    }
    // Взводимся снова, когда скачок улёгся. Пока не улёгся — новая атака только если она заметно сильнее прошлой
    // (шорох пальца перед щипком: огибающая растёт без паузы, а щипок всё равно должен стать отдельной атакой).
    if (!this.armed && k - this.lastTrigStep >= this.nRearm && bestRise < this.weakDb * 0.6) this.armed = true;
    const need = this.armed ? this.weakDb : Math.max(this.weakDb, this.lastPeakRise + this.opts.upgradeDb);
    if (bestRise >= need && k >= this.nRef) {
      this.armed = false;
      this.trigStep = k; this.lastTrigStep = k;
      this.trigBand = bestBand; this.trigRise = bestRise; this.trigBody = bodyRise;
    }
  }

  /** Атака досмотрена до пика: найти её точное начало и сообщить. */
  private report(onOnset?: (o: Onset) => void): void {
    if (!onOnset) return;
    const b = this.trigBand, env = this.env[b], em = this.envMask, k1 = this.steps - 1;
    const kTrig = this.trigStep;
    const kBack = kTrig - this.nFast - this.nGap + 1; // раньше — уже «до этого»
    // пик огибающей (по шагам) за время атаки
    let peak = 0;
    for (let j = kBack; j <= k1; j++) { const e = env[j & em]; if (e > peak) peak = e; }
    // начало: первый шаг, где огибающая выше порога срабатывания и не ниже доли пика
    const level = Math.max(this.trigLevel[b] / this.thrRatio * 2, peak * this.opts.startFraction);
    let j = kBack;
    while (j < k1 && env[j & em] < level) j++;
    const cur = env[j & em], prev = env[(j - 1) & em];
    // внутри шага — линейно по логарифму энергии между серединами соседних шагов
    let frac = 0.5;
    if (cur > level && prev < level) {
      const lp = Math.log(Math.max(prev, 1e-14)), lc = Math.log(cur);
      frac = Math.min(1, Math.max(0, (Math.log(level) - lp) / (lc - lp)));
    }
    const sample = Math.max(0, (j - 0.5 + frac) * this.step);
    onOnset({
      sample, time: sample / this.sampleRate, strength: this.trigRise, band: b, strong: this.trigRise >= this.opts.riseDb,
      bodyStrength: this.trigBody,
      triggerSample: (kTrig + 1) * this.step, reportSample: this.pos,
    });
  }

  /**
   * Скопировать length отсчётов полосы band, начиная с номера start (от начала потока), в out.
   * false — если этот кусок уже вытеснен из буфера или ещё не пришёл.
   */
  copy(band: number, start: number, length: number, out: Float32Array): boolean {
    if (start < 0 || start + length > this.pos || this.pos - start > this.ringSize) return false;
    const s = this.sig[band], mask = this.mask;
    const a = start & mask;
    if (a + length <= this.ringSize) out.set(s.subarray(a, a + length), 0);
    else { const n = this.ringSize - a; out.set(s.subarray(a), 0); out.set(s.subarray(0, length - n), n); }
    return true;
  }

  /** Средняя энергия полосы band на отсчётах [start, end) — по самим отсчётам. NaN, если куска нет в буфере. */
  power(band: number, start: number, end: number): number {
    start = Math.max(0, Math.floor(start)); end = Math.min(this.pos, Math.floor(end));
    if (end <= start || this.pos - start > this.ringSize) return NaN;
    const s = this.sig[band], mask = this.mask;
    let e = 0;
    for (let i = start; i < end; i++) { const v = s[i & mask]; e += v * v; }
    return e / (end - start);
  }

  /**
   * Для графика «что слышит детектор»: самый большой скачок с прошлого вызова — огибающая в этот момент
   * и порог, который ей надо было пересечь (обе — амплитуды, 0…1). Вызов сбрасывает накопленное.
   */
  takeView(): { env: number; threshold: number; riseDb: number } {
    const v = { env: this.viewEnv, threshold: this.viewThr, riseDb: this.viewRise };
    this.viewRise = -Infinity;
    return v;
  }
}
