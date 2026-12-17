// Проверка аккорда. Чистый TS без DOM: работает и в браузере (внутри потока нот), и в node-тестах.
//
// «Не распознаём, а проверяем»: игра знает, какой аккорд должен прозвучать, и спрашивает про каждую его ноту —
// «есть она в звуке сразу после удара или нет». Полифонического распознавания («что это за аккорд?») здесь нет.
//
// Как проверяется одна нота:
//   1) кусок звука после атаки (≈140 мс) → спектр: прореживание до ~11 кГц, окно Хэмминга, БПФ с запасом по длине
//      (шаг сетки ~1,3 Гц);
//   2) у ноты смотрим её частоту и обертоны (частичные тоны): f, 2f, 3f … до 2 кГц, не больше шести;
//   3) частичный тон «есть», если на его частоте в спектре горб: вершина — не дальше ±35 центов от частоты,
//      не ниже пола (−34 дБ от самого громкого горба), по обе стороны от неё уровень спадает так, как положено
//      синусоиде, и это не «юбка» громкого соседа. Сосед на полутон выше или ниже даёт горб у себя, а не у нас, —
//      это и есть «энергия на частоте ноты против соседних полутонов»;
//   4) нота «есть», если на месте её основной тон и хотя бы один из следующих обертонов. Чем слабее основной
//      тон, тем строже: слабому нужен собственный обертон — не совпадающий с обертонами уже найденных нот;
//   5) басовые ноты (ниже 125 Гц) проверяются по обертонам со 2-го по 5-й: основной тон на 80–120 Гц окно в
//      0,14 с от соседнего полутона не отличает (нижняя ми и фа — 82 и 87 Гц, а окно различает ~7 Гц), к тому
//      же там гудит корпус;
//   6) ноту не засчитываем, если её «объясняет» чужая нота октавой или дуодецимой ниже, которой в аккорде нет;
//   7) если спектр ровный, без выраженных горбов (скрип пальцев, шум комнаты), — не засчитываем ничего.
//
// Чего проверка НЕ умеет (и почему порог «N из M», а не «все ноты»):
//   • отличить ноту от её же октавы или квинты через октаву, когда найдена нота ниже: обертоны нижней ми — это
//     ми всех октав и си. Такая нота («эхо») считается «есть» (в пользу игрока), но только если в аккорде
//     найдены хотя бы две самостоятельные ноты: одна басовая струна за аккорд не сойдёт;
//   • услышать струну, которую удар не задел: удар вверх цепляет 3–4 тонкие струны, толстые в это время молчат
//     или дозвучивают;
//   • отличить хвост прошлого аккорда от тихо сыгранной ноты: если струна ещё звучит, нота «есть».

import { midiToFreq } from '../game/music';
import { Fft } from './fft';

// ───────────────────────────── опции ─────────────────────────────

export interface ChordCheckOptions {
  /** Обертоны выше этой частоты не смотрим, Гц. */
  maxHz: number;
  /** Сколько частичных тонов ноты смотреть (основной тон — первый). */
  maxPartials: number;
  /** Горб считается «на частоте ноты», если он не дальше этого от неё, центы. */
  tolCents: number;
  /**
   * Горб ищем чуть шире допуска (ещё на столько центов в каждую сторону): если вершина оказалась в этой добавке,
   * значит, звучит не наша частота, а соседняя, и мы видим её склон.
   */
  peakMarginCents: number;
  /** Допуск не уже этого, в единицах 1 / T (T — длина куска в секундах): точнее вершину горба на низах не найти. */
  tolMin: number;
  /**
   * Горб — это когда по обе стороны от вершины уровень падает. Смотрим на расстоянии valleyAt / T герц от вершины
   * (у чистой синусоиды под окном Хэмминга там −4,5 дБ)…
   */
  valleyAt: number;
  /** …и требуем такую долю этого «положенного» спада с каждой стороны. Широкий бугор без спада — не нота. */
  contrastShare: number;
  /** Пол: частичный тон тише самого громкого горба в спектре больше чем на столько дБ — его нет. */
  floorDb: number;
  /**
   * Рядом с громким горбом (ближе skirtReach / T герц) слабый горб должен быть не тише его больше чем на skirtDb дБ:
   * струна гаснет, пока мы её слушаем, и от этого вокруг каждого громкого горба стоит «юбка» из мелких бугров
   * на −30…−36 дБ — ровно там, где сидят соседние полутона.
   */
  skirtReach: number;
  skirtDb: number;
  /**
   * Ноты с основным тоном ниже этой частоты (нижняя ми … си: 82–123 Гц) проверяются только по обертонам:
   * на 95–110 Гц после каждого удара гудит корпус гитары, и основной тон басовой струны в этом гуле не разглядеть.
   */
  bassHz: number;
  /**
   * …но что-то на месте основного тона у басовой ноты всё-таки должно звучать: в полосе ±bassReach / T герц вокруг
   * него уровень не ниже пола. Форму и точное место горба не спрашиваем (на 80–120 Гц коротким окном их не
   * разглядеть: рядом дозвучивает бас прошлого аккорда и гудит корпус). 0 — не спрашивать вовсе.
   */
  bassReach: number;
  /**
   * Основной тон не тише самого громкого горба больше чем на столько дБ — «уверенный»: ноте хватает его и одного
   * из двух следующих обертонов. Слабому основному тону нужен ещё и собственный обертон — такой, который не
   * совпадает с обертонами уже найденных нот аккорда.
   */
  strongDb: number;
  /** Допуск по частоте для «уверенного» горба (не тише −strongDb), центы: см. про раздвоенный горб в partial(). */
  strongTolCents: number;
  /** Основной тон не тише самого громкого горба больше чем на столько дБ — «громкий»: в поддержку годится и 4-й обертон. */
  loudDb: number;
  /**
   * «Есть ли тут вообще ноты»: самый громкий горб спектра должен возвышаться над серединой (медианой) спектра
   * не меньше чем на столько дБ. У аккорда — 30–50 дБ (узкие горбы над тишиной), у скрипа пальцев по струнам и
   * шума комнаты — 8–17 дБ (ровный спектр, «горбы» в нём случайные). Ниже порога — ни одна нота не засчитывается.
   */
  tonalDb: number;
  /** Абсолютный пол, амплитуда синусоиды 0…1: тише — нет (тишина и шум комнаты). 0,0004 ≈ −68 дБ. */
  floorAmp: number;
  /** Запас длины БПФ: во сколько раз сетка частот мельче, чем 1 / T. */
  pad: number;
  /** Окно перед БПФ. */
  window: 'hann' | 'hamming';
  /** Ниже этой частоты нот не бывает, Гц (нижняя ми — 82,4; с запасом на опущенный строй). */
  minHz: number;
  /** «Чужая нота ниже» считается звучащей, если её собственные обертоны не тише основного тона проверяемой ноты больше чем на столько дБ. */
  foreignDb: number;
}

export const CHORD_CHECK_DEFAULTS: ChordCheckOptions = {
  maxHz: 2000,
  maxPartials: 6,
  tolCents: 35,
  peakMarginCents: 25,
  tolMin: 0.25,
  valleyAt: 0.8,
  contrastShare: 0.35,
  floorDb: 34,
  skirtReach: 3,
  skirtDb: 24,
  bassHz: 125,
  bassReach: 1,
  strongDb: 24,
  strongTolCents: 45,
  loudDb: 12,
  tonalDb: 24,
  floorAmp: 0.0004,
  pad: 4,
  window: 'hamming',
  minHz: 70,
  foreignDb: 10,
};

// ───────────────────────────── результат ─────────────────────────────

/** Один частичный тон ноты: что нашли на его частоте. */
export interface PartialCheck {
  /** Номер: 1 — основной тон. */
  h: number;
  hz: number;
  /** Уровень на частоте, дБ относительно самого громкого горба спектра (0 — он и есть). */
  levelDb: number;
  /** На сколько дБ вершина горба выше его склонов (меньшее из двух: слева и справа). */
  contrastDb: number;
  /** Где вершина горба: отклонение от частоты частичного тона, центы. */
  offCents: number;
  present: boolean;
}

export interface ChordNoteCheck {
  midi: number;
  found: boolean;
  /** Оценка 0…1: насколько уверенно нота есть в звуке (для картинки). */
  score: number;
  partials: PartialCheck[];
  /** Основной тон ноты — обертон более низкой ноты того же аккорда (октава, дуодецима): по спектру её не отличить. */
  echo: boolean;
  /** Ноту «объясняет» чужая нота на октаву (2) или дуодециму (3) ниже, которой в аккорде нет. */
  foreign?: number;
}

export interface ChordCheck {
  /** По каждой ожидаемой ноте, в том же порядке. */
  notes: ChordNoteCheck[];
  /** Найденные и не найденные ноты (MIDI). */
  found: number[];
  missing: number[];
  /** Доля найденных нот, 0…1. */
  score: number;
  /** Громкость куска, RMS 0…1. */
  rms: number;
  /** На сколько дБ самый громкий горб выше середины спектра: у аккорда 30–50, у шума 8–17. */
  tonalDb: number;
}

// ───────────────────────────── проверка ─────────────────────────────

const centsRatio = (c: number) => Math.pow(2, c / 1200);

export class ChordChecker {
  readonly sampleRate: number;
  readonly opts: ChordCheckOptions;
  /** Во сколько раз прореживаем звук перед БПФ (выше 2 кГц нам не нужно). */
  readonly decimate: number;

  private readonly plans = new Map<number, Fft>();
  private dec: Float64Array = new Float64Array(0);
  private mag: Float32Array = new Float32Array(0);
  private binHz = 0;
  private bins = 0;
  private windowSec = 0;
  private peak = 0;
  private rms = 0;
  private tonal = 0;
  private sorted: Float32Array = new Float32Array(0);

  constructor(sampleRate: number, opts: Partial<ChordCheckOptions> = {}) {
    this.sampleRate = sampleRate;
    this.opts = { ...CHORD_CHECK_DEFAULTS, ...opts };
    // после прореживания должно остаться не меньше ~2,6 × maxHz отсчётов в секунду
    this.decimate = Math.max(1, Math.floor(sampleRate / (this.opts.maxHz * 5.2)));
  }

  /** Длина последнего разобранного куска, сек. */
  get seconds(): number { return this.windowSec; }

  /**
   * Разобрать кусок звука (сразу после атаки): посчитать спектр. Потом можно сколько угодно раз спрашивать check().
   * samples — как есть с микрофона или уже обрезанные по частоте; длина 60–200 мс.
   */
  analyze(samples: ArrayLike<number>, from = 0, to = samples.length): void {
    const o = this.opts;
    const D = this.decimate, n = Math.floor((to - from) / D);
    this.windowSec = (n * D) / this.sampleRate;
    if (this.dec.length < n) this.dec = new Float64Array(n);
    const y = this.dec;
    // прореживание с треугольным усреднением (два скользящих средних подряд): выше половины новой частоты
    // дискретизации почти ничего не остаётся, а до 2 кГц спад меньше 1 дБ
    let mean = 0, e = 0;
    for (let i = 0; i < n; i++) {
      const c = from + i * D;
      let s = 0, w = 0;
      for (let k = -(D - 1); k <= D - 1; k++) { const j = c + k; if (j < from || j >= to) continue; const g = D - Math.abs(k); s += g * samples[j]; w += g; }
      const v = w > 0 ? s / w : 0;
      y[i] = v; mean += v;
    }
    mean = n ? mean / n : 0;
    let N = 256;
    while (N < n * this.opts.pad) N <<= 1;
    let plan = this.plans.get(N);
    if (!plan) { plan = new Fft(N); this.plans.set(N, plan); }
    const re = plan.re, im = plan.im;
    re.fill(0); im.fill(0);
    let wsum = 0;
    for (let i = 0; i < n; i++) {
      const w = o.window === 'hann' ? 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n) : 0.54 - 0.46 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
      const v = y[i] - mean;
      re[i] = v * w; wsum += w; e += v * v;
    }
    this.rms = n ? Math.sqrt(e / n) : 0;
    plan.run();
    const fs = this.sampleRate / D;
    this.binHz = fs / N;
    const bins = Math.min(N / 2, Math.ceil((this.opts.maxHz * 1.15) / this.binHz) + 2);
    if (this.mag.length < bins) this.mag = new Float32Array(bins);
    const mag = this.mag, k = wsum > 0 ? 2 / wsum : 0;
    let peak = 0;
    const kLo = Math.floor(60 / this.binHz);
    for (let b = 0; b < bins; b++) { const m = Math.hypot(re[b], im[b]) * k; mag[b] = m; if (b >= kLo && m > peak) peak = m; }
    this.bins = bins; this.peak = peak;
    // середина спектра (медиана уровня от minHz до maxHz) — с ней сравнивается пик: шум это или ноты
    const a = Math.max(1, Math.floor(o.minHz / this.binHz)), b = Math.min(bins, Math.ceil(o.maxHz / this.binHz));
    if (b - a > 8) {
      if (this.sorted.length !== b - a) this.sorted = new Float32Array(b - a);
      this.sorted.set(mag.subarray(a, b));
      this.sorted.sort();
      const med = this.sorted[(b - a) >> 1];
      this.tonal = peak > 0 ? (med > 0 ? 20 * Math.log10(peak / med) : 120) : 0;
    } else this.tonal = 0;
  }

  /** Самый высокий уровень спектра на частотах [lo, hi] Гц. */
  private maxIn(lo: number, hi: number): number {
    const mag = this.mag;
    let a = Math.max(1, Math.floor(lo / this.binHz)), b = Math.min(this.bins - 1, Math.ceil(hi / this.binHz));
    let m = 0;
    for (; a <= b; a++) if (mag[a] > m) m = mag[a];
    return m;
  }

  /** На сколько дБ спадает горб окна на расстоянии d (в единицах 1 / T) от вершины. */
  private lobeDropDb(d: number): number {
    const a0 = this.opts.window === 'hann' ? 0.5 : 0.54, a1 = 1 - a0;
    const sinc = (x: number) => (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
    const w = Math.abs(a0 * sinc(d) + (a1 / 2) * (sinc(d - 1) + sinc(d + 1))) / a0;
    return w > 1e-6 ? -20 * Math.log10(w) : 120;
  }

  /** Уровень спектра на частоте hz (между соседними точками сетки — линейно). */
  private at(hz: number): number {
    const x = hz / this.binHz, k = Math.floor(x);
    if (k < 1 || k + 1 >= this.bins) return 0;
    return this.mag[k] + (this.mag[k + 1] - this.mag[k]) * (x - k);
  }

  /** Один частичный тон на частоте hz: есть ли там горб. */
  private partial(h: number, hz: number, floor: number): PartialCheck {
    const o = this.opts, T = this.windowSec, bin = this.binHz, mag = this.mag;
    const tolHz = Math.max(hz * (centsRatio(o.tolCents) - 1), T > 0 ? o.tolMin / T : 0);
    const reach = tolHz + hz * (centsRatio(o.peakMarginCents) - 1);
    // вершина в окрестности частоты
    let k0 = Math.max(1, Math.floor((hz - reach) / bin)), k1 = Math.min(this.bins - 2, Math.ceil((hz + reach) / bin)), kp = -1, a = 0;
    for (let k = k0; k <= k1; k++) if (mag[k] > a) { a = mag[k]; kp = k; }
    const none: PartialCheck = { h, hz, present: false, levelDb: -120, contrastDb: 0, offCents: 0 };
    if (kp < 0 || a <= 0 || T <= 0) return none;
    // точнее — параболой по трём точкам
    const y0 = mag[kp - 1], y2 = mag[kp + 1], den = y0 - 2 * a + y2;
    const fp = (kp + (den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den)) : 0)) * bin;
    // Чистая синусоида даёт горб известной формы: на расстоянии valleyAt / T от вершины он спадает на известное
    // число дБ. Требуем долю этого спада с обеих сторон. Широкий бугор без спада — не нота: это гул корпуса после
    // удара или «брызги» от струны, которая начала звучать посреди куска.
    const dv = o.valleyAt / T;
    const side = Math.max(this.at(fp - dv), this.at(fp + dv));
    const contrastDb = side > 0 ? 20 * Math.log10(a / side) : 60;
    const need = o.contrastShare * this.lobeDropDb(o.valleyAt);
    const offCents = 1200 * Math.log2(fp / hz);
    // «юбка» громкого соседа: самый высокий уровень в пределах skirtReach / T от вершины
    const reachS = o.skirtReach / T;
    let top = a;
    k0 = Math.max(1, Math.floor((fp - reachS) / bin)); k1 = Math.min(this.bins - 1, Math.ceil((fp + reachS) / bin));
    for (let k = k0; k <= k1; k++) if (mag[k] > top) top = mag[k];
    const skirtOk = a >= top * Math.pow(10, -o.skirtDb / 20);
    return {
      h, hz, contrastDb, offCents,
      // Вершина должна стоять на частоте ноты (в допуске), а не сбоку от неё. Громкому горбу допуск чуть шире:
      // когда две струны дают одну частоту и чуть расходятся, они на мгновение гасят друг друга, и горб
      // раздваивается — вершины уезжают на 35–40 центов в стороны. Слабому горбу такой поблажки нет: на его
      // уровне хватает мусора.
      present: a >= floor && skirtOk && contrastDb >= need
        && (Math.abs(fp - hz) <= tolHz || (Math.abs(offCents) <= o.strongTolCents && a >= this.peak * Math.pow(10, -o.strongDb / 20))),
      levelDb: this.peak > 0 ? 20 * Math.log10(a / this.peak) : -120,
    };
  }

  /** Есть ли в разобранном куске ноты expected (MIDI). */
  check(expected: readonly number[]): ChordCheck {
    const o = this.opts;
    const floor = Math.max(o.floorAmp, this.peak * Math.pow(10, -o.floorDb / 20));
    const tolSemi = o.tolCents / 100;
    const notes: ChordNoteCheck[] = [];
    // частоты частичных тонов всех ожидаемых нот: то, что на них звучит, «чужой нотой» не объяснишь
    const own: number[] = [];
    for (const midi of expected) { const f0 = midiToFreq(midi); for (let h = 1; h <= o.maxPartials && h * f0 <= o.maxHz; h++) own.push(h * f0); }
    const isOwn = (hz: number) => own.some((f) => Math.abs(12 * Math.log2(hz / f)) <= tolSemi);

    for (const midi of expected) {
      const f0 = midiToFreq(midi);
      const partials: PartialCheck[] = [];
      for (let h = 1; h <= o.maxPartials && h * f0 <= o.maxHz; h++) partials.push(this.partial(h, h * f0, floor));
      let core = 0;
      for (let h = 0; h < Math.min(3, partials.length); h++) if (partials[h].present) core++;
      notes.push({ midi, found: false, score: 0, partials, echo: false, core } as ChordNoteCheck & { core: number });
    }

    // Снизу вверх: нижние ноты решают, как читать верхние.
    const order = notes.map((_, i) => i).sort((a, b) => notes[a].midi - notes[b].midi);
    const isHarmonicOf = (hi: number, lo: number) => { const d = hi - lo; return d === 12 || d === 19 || d === 24 || d === 28; };
    let indep = 0;
    // частоты частичных тонов уже найденных (более низких) нот: что на них звучит, новой ноте в заслугу не идёт
    const taken: number[] = [];
    // Совпало точно (октава, квинта: до 8 центов) — объяснён. Совпало приблизительно (большая терция и 5-й обертон
    // расходятся на 14 центов) — смотрим, к чему ближе вершина горба: к частоте этой ноты или к чужому обертону.
    const explained = (q: PartialCheck) => taken.some((f) => {
      const d = 1200 * Math.log2(f / q.hz);
      return Math.abs(d) <= o.tolCents && (Math.abs(d) <= 8 || Math.abs(q.offCents - d) <= Math.abs(q.offCents));
    });
    for (const i of order) {
      const n = notes[i] as ChordNoteCheck & { core: number };
      const p = n.partials, f0 = midiToFreq(n.midi);
      const p1 = p.length > 0 && p[0].present;
      // «Эхо»: основной тон ноты — обертон более низкой НАЙДЕННОЙ ноты аккорда (октава, дуодецима, две октавы).
      // По спектру такую ноту не проверить: её частоты уже заняты обертонами нижней.
      n.echo = notes.some((m) => m.found && isHarmonicOf(n.midi, m.midi));
      const has = (h: number) => p.length >= h && p[h - 1].present;
      let ok: boolean;
      if (p.length < 2) ok = p1;
      else if (n.echo) {
        // У «эха» основной тон может пропасть (две струны на одной частоте гасят друг друга) — хватает любых
        // двух из первых трёх частичных тонов.
        ok = n.core >= 2;
      } else if (f0 < o.bassHz) {
        // Басовая нота (нижняя ми … си). Её основной тон коротким окном от соседнего полутона не отличить, к тому
        // же на 95–110 Гц после удара гудит корпус. Поэтому полутон проверяют обертоны со 2-го по 5-й: нужен 3-й,
        // причём уверенный (его нет у октавы этой ноты: одной верхней ми мало, чтобы «найти» нижнюю), и ещё два из трёх остальных
        // (их нет у квинты через октаву — иначе ля большой октавы «находилась» бы в до мажоре по одной только ми,
        // её 3-му обертону). А от основного тона нужно только, чтобы на его месте вообще что-то звучало: без этого
        // бас «находился» бы и тогда, когда играют одни тонкие струны — его октаву и квинту.
        const upper = (has(2) ? 1 : 0) + (has(3) ? 1 : 0) + (has(4) ? 1 : 0) + (has(5) ? 1 : 0);
        const base = o.bassReach <= 0 || p1 || this.maxIn(f0 - o.bassReach / this.windowSec, f0 + o.bassReach / this.windowSec) >= floor;
        ok = base && has(3) && p[2].levelDb >= -o.strongDb && upper >= 3;
      } else {
        // Обычная нота: основной тон и хотя бы один из двух следующих обертонов. Если основной тон — один из самых
        // громких горбов спектра, годится и 4-й обертон: у терции аккорда 2-й и 3-й сливаются с пятыми обертонами
        // тоники и квинты (те всего на 14 центов ниже) в один широкий бугор. Если же основной тон слабый
        // (на таком уровне бывает и мусор: «юбки» громких соседей, хвост прошлого аккорда), то нужен обертон,
        // который не совпадает с обертонами уже найденных нот, — совпадение доказывает чужую ноту, а не эту.
        let excl = 0;
        for (let h = 2; h <= 4; h++) if (has(h) && !explained(p[h - 1])) excl++;
        ok = p1 && (p[0].levelDb >= -o.loudDb ? n.core >= 2 || has(4) : p[0].levelDb >= -o.strongDb ? n.core >= 2 : excl >= 1);
      }
      // …и её не объясняет «чужая» нота ниже: всё, что есть у ноты X, есть и у ноты на октаву (или на дуодециму)
      // ниже — это её чётные (каждый третий) обертоны. Если у той нижней ноты громко звучат и остальные обертоны,
      // а в аккорде её нет, значит, играют её, а не X.
      if (ok && !n.echo) {
        const ref = p[0].levelDb - o.foreignDb;
        for (const k of [2, 3]) {
          const g0 = f0 / k;
          if (g0 < o.minHz || expected.some((m) => Math.abs(12 * Math.log2(g0 / midiToFreq(m))) <= 0.5)) continue;
          let usable = 0, there = 0;
          for (let j = 1; j <= 5 && j * g0 <= o.maxHz; j++) {
            if (j % k === 0 || isOwn(j * g0)) continue;
            usable++;
            const q = this.partial(j, j * g0, floor);
            if (q.present && q.levelDb >= ref) there++;
          }
          if (usable >= 2 && there >= 2) n.foreign = k;
        }
        if (n.foreign) ok = false;
      }
      n.found = ok;
      const seen = f0 < o.bassHz ? ((has(2) ? 1 : 0) + (has(3) ? 1 : 0) + (has(4) ? 1 : 0) + (has(5) ? 1 : 0)) * 0.75 : n.core + (has(4) ? 0.5 : 0);
      n.score = Math.min(1, seen / Math.min(3, Math.max(1, p.length))) * (n.foreign ? 0.4 : 1);
      if (ok && !n.echo) indep++;
      if (ok) for (let h = 1; h * f0 <= o.maxHz * 1.05; h++) taken.push(h * f0);
    }
    // Эхо идёт в зачёт, только если найдены хотя бы две самостоятельные ноты: одна басовая струна не должна сойти
    // за аккорд (у нижней ми в обертонах — ми всех октав и си).
    const mayBeIndep = notes.filter((n) => !expected.some((m) => isHarmonicOf(n.midi, m))).length;
    const echoesCount = indep >= Math.min(2, mayBeIndep);
    // ровный спектр без выраженных горбов — это шум или скрип, а не струны: «найденное» в нём случайно
    const noise = this.tonal < o.tonalDb;
    const found: number[] = [], missing: number[] = [];
    for (const n of notes) {
      if (n.echo && n.found && !echoesCount) { n.found = false; n.score *= 0.5; }
      if (noise && n.found) { n.found = false; n.score *= 0.3; }
      delete (n as { core?: number }).core;
      (n.found ? found : missing).push(n.midi);
    }
    return { notes, found, missing, score: expected.length ? found.length / expected.length : 0, rms: this.rms, tonalDb: this.tonal };
  }
}

/** Одноразовая проверка: кусок звука после атаки и ожидаемые ноты (MIDI) → по каждой «есть / нет» и оценка. */
export function checkChord(samples: ArrayLike<number>, sampleRate: number, expected: readonly number[], opts: Partial<ChordCheckOptions> = {}): ChordCheck {
  const c = new ChordChecker(sampleRate, opts);
  c.analyze(samples);
  return c.check(expected);
}
