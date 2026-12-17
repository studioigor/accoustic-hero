// Детектор ударов при игре боем. Каждый удар должен вызвать отдельную атаку.
//
// Зачем он, если есть детектор атаки onset.ts. Тот смотрит на громкость в четырёх широких полосах, и одиночный
// щипок ловит с точностью до долей миллисекунды. Но удар по струнам, которые ещё звенят от прошлого удара, общую
// громкость почти не меняет: шесть струн звучали — шесть и звучат. На записи боя 90 BPM детектор громкости
// видит 36 ударов из 48, а тихие удары вверх поверх громкого удара вниз не видит совсем.
//
// Здесь — «спектральный поток»: спектр за последние ~46 мс сравнивается со спектром чуть раньше, по каждой
// частоте отдельно, и складывается только РОСТ. Звенящая струна понемногу гаснет — роста нет. Новый удар
// добавляет каждой задетой струне свежие обертоны — рост есть на десятках частот сразу, даже если общая
// громкость не изменилась.
//
// Точного времени удара отсюда не взять (окно в 46 мс размазывает), поэтому время берётся у детектора громкости,
// если он тоже заметил удар. В остальных случаях используем оценку по спектру с точностью до нескольких мс.

import { Fft } from './fft';

export interface StrumFluxOptions {
  /** Длина окна спектра, мс (округляется до степени двойки в отсчётах: 2048 при 44,1 и 48 кГц). */
  windowMs: number;
  /** Шаг между спектрами, мс (кратно 128 отсчётам: 256 отсчётов = 5,8 мс). */
  hopMs: number;
  /**
   * Полоса, в которой считаем рост, Гц. Только верх (3–8 кГц): удар — это щелчок медиатора или ногтя по каждой
   * струне, он весь наверху. Внизу звенящие струны «дышат» сами по себе (биения между струнами дают рост на
   * отдельных частотах без всякого удара), и тихий удар в этом дыхании тонет. Замер на записях боя (44,1 и 48 кГц,
   * разные сдвиги): в полосе 80–8000 Гц самый слабый удар давал 0,25 дБ при 0,20 дБ между ударами; в полосе
   * 3–8 кГц — 0,32 против 0,16.
   */
  loHz: number;
  hiHz: number;
  /** С каким прошлым сравниваем: спектры от lagMs до lagMs + refMs назад, по каждой частоте берётся максимум. */
  lagMs: number;
  refMs: number;
  /** Пол, амплитуда 0…1: тише — ростом не считается (шум комнаты). 0,0003 = −70 дБ. */
  floorAmp: number;
  /** Удар — когда средний рост по всем частотам полосы не меньше этого, дБ. */
  minFlux: number;
  /** После срабатывания столько мс следим за пиком (и только потом сообщаем). */
  peakMs: number;
  /** Новый удар — не раньше чем через столько мс после предыдущего. */
  refractoryMs: number;
  /** На сколько мс срабатывание запаздывает от начала удара (вычитается из оценки времени; замер на записях). */
  delayMs: number;
}

export const STRUM_FLUX_DEFAULTS: StrumFluxOptions = {
  windowMs: 46,
  hopMs: 5.8,
  loHz: 3000,
  hiHz: 8000,
  lagMs: 23,
  refMs: 23,
  floorAmp: 3e-4,
  minFlux: 0.24,
  peakMs: 24,
  refractoryMs: 70,
  delayMs: 20,
};

export interface StrumOnset {
  /** Оценка момента удара: номер отсчёта от начала потока. */
  sample: number;
  time: number;
  /** Сила: средний рост спектра на пике, дБ. Тихий удар поверх звенящего аккорда — 0,3…2; удар из тишины — 8…20. */
  flux: number;
  /** Номер отсчёта, на котором удар замечен, и на котором о нём сообщили. */
  triggerSample: number;
  reportSample: number;
}

export class StrumFlux {
  readonly sampleRate: number;
  readonly opts: StrumFluxOptions;
  /** Длина окна и шаг, отсчёты. */
  readonly size: number;
  readonly hop: number;

  private readonly fft: Fft;
  private readonly win: Float64Array;
  private readonly ring: Float32Array;
  private readonly k0: number;
  private readonly nb: number;
  private readonly hist: Float32Array[] = [];
  private readonly nLag: number;
  private readonly nRef: number;
  private readonly nPeak: number;
  private readonly nRefractory: number;
  private readonly norm: number;
  private pos = 0;
  private sinceHop = 0;
  private frames = 0;
  // срабатывание
  private trigFrame = -1;
  private trigPeak = 0;
  private lastTrig = -1e9;
  /** Последнее значение потока, дБ (для графика «как слышит»). */
  last = 0;

  constructor(sampleRate: number, opts: Partial<StrumFluxOptions> = {}) {
    this.sampleRate = sampleRate;
    const o = (this.opts = { ...STRUM_FLUX_DEFAULTS, ...opts });
    let n = 256;
    while (n * 1.42 < (sampleRate * o.windowMs) / 1000) n <<= 1;
    this.size = n;
    this.hop = Math.max(128, Math.round((sampleRate * o.hopMs) / 1000 / 128) * 128);
    this.fft = new Fft(n);
    this.win = new Float64Array(n);
    let wsum = 0;
    for (let i = 0; i < n; i++) { this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n); wsum += this.win[i]; }
    this.norm = 2 / wsum;
    this.ring = new Float32Array(n);
    this.k0 = Math.max(1, Math.ceil((o.loHz * n) / sampleRate));
    this.nb = Math.max(1, Math.min(n / 2 - 1, Math.floor((o.hiHz * n) / sampleRate)) - this.k0 + 1);
    const hopMs = (this.hop / sampleRate) * 1000;
    this.nLag = Math.max(1, Math.round(o.lagMs / hopMs));
    this.nRef = Math.max(1, Math.round(o.refMs / hopMs));
    this.nPeak = Math.max(1, Math.round(o.peakMs / hopMs));
    this.nRefractory = Math.max(1, Math.round(o.refractoryMs / hopMs));
    for (let i = 0; i < this.nLag + this.nRef + 1; i++) this.hist.push(new Float32Array(this.nb));
  }

  reset(): void {
    this.ring.fill(0);
    for (const h of this.hist) h.fill(0);
    this.pos = 0; this.sinceHop = 0; this.frames = 0; this.trigFrame = -1; this.trigPeak = 0; this.lastTrig = -1e9; this.last = 0;
  }

  /** Принять отсчёты samples[from … to). Найденные удары приходят в onOnset. */
  process(samples: ArrayLike<number>, from: number, to: number, onOnset?: (o: StrumOnset) => void): void {
    const ring = this.ring, mask = this.size - 1;
    let pos = this.pos, since = this.sinceHop;
    for (let i = from; i < to; i++) {
      ring[pos & mask] = samples[i];
      pos++;
      if (++since === this.hop) { since = 0; this.pos = pos; this.frame(onOnset); }
    }
    this.pos = pos; this.sinceHop = since;
  }

  private frame(onOnset?: (o: StrumOnset) => void): void {
    const n = this.size, mask = n - 1, re = this.fft.re, im = this.fft.im, win = this.win, ring = this.ring;
    const start = this.pos - n; // может быть < 0 в самом начале: там в кольце нули
    for (let i = 0; i < n; i++) { re[i] = ring[(start + i) & mask] * win[i]; im[i] = 0; }
    this.fft.run();
    const o = this.opts, nb = this.nb, k0 = this.k0, norm = this.norm, eps = o.floorAmp;
    const H = this.hist.length, t = this.frames;
    const cur = this.hist[t % H];
    for (let k = 0; k < nb; k++) { const b = k0 + k; cur[k] = 20 * Math.log10(Math.hypot(re[b], im[b]) * norm + eps); }
    let flux = 0;
    if (t >= this.nLag + this.nRef) {
      for (let k = 0; k < nb; k++) {
        let m = -Infinity;
        for (let j = t - this.nLag - this.nRef + 1; j <= t - this.nLag; j++) {
          const F = this.hist[j % H];
          let v = F[k];
          if (k > 0 && F[k - 1] > v) v = F[k - 1];
          if (k + 1 < nb && F[k + 1] > v) v = F[k + 1];
          if (v > m) m = v;
        }
        const d = cur[k] - m;
        if (d > 0) flux += d;
      }
      flux /= nb;
    }
    this.last = flux;
    this.frames = t + 1;

    if (this.trigFrame >= 0) {
      if (flux > this.trigPeak) this.trigPeak = flux;
      if (t - this.trigFrame >= this.nPeak) {
        if (onOnset) {
          const trig = (this.trigFrame + 1) * this.hop;
          const sample = Math.max(0, trig - (o.delayMs * this.sampleRate) / 1000);
          onOnset({ sample, time: sample / this.sampleRate, flux: this.trigPeak, triggerSample: trig, reportSample: this.pos });
        }
        this.trigFrame = -1;
      }
      return;
    }
    if (flux >= o.minFlux && t - this.lastTrig >= this.nRefractory) {
      this.trigFrame = t; this.lastTrig = t; this.trigPeak = flux;
    }
  }
}
