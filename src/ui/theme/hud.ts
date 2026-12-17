// Плашки HUD: счёт, комбо, прогресс песни, микрофон, мини-тюнер.
// Каждая — маленький класс с методами set…, внутри свои микроанимации.
//
// Плашки меняют DOM не чаще 30 раз в секунду и только когда на экране что-то сдвинулось:
// каждая правка — это пересчёт вёрстки и перерисовка слоя поверх 3D-сцены. На экране 120 Гц
// правки на каждом кадре занимали видеопроцесс браузера настолько, что кадры начинали выпадать.
import { h } from './dom';
import { Spring, onFrame, replayClass } from './anim';

const fmt = new Intl.NumberFormat('en-US');
const STEP = 1 / 31;

/** Счёт: цифры докручиваются к новому значению, на прибавке — «прыжок». */
export class ScoreCounter {
  readonly el: HTMLElement;
  private valueEl: HTMLElement;
  private shown = 0;
  private target = 0;
  private wait = 0;
  private stop: () => void;
  constructor(label = 'SCORE') {
    this.valueEl = h('div.ah-score__value', null, '0');
    this.el = h('div.ah-score', null, h('div.ah-score__label', null, label), this.valueEl);
    this.stop = onFrame((frame) => {
      if (this.shown === this.target) { this.wait = 0; return; }
      this.wait += frame;
      if (this.wait < STEP) return;
      const dt = Math.min(0.05, this.wait);
      this.wait = 0;
      const diff = this.target - this.shown;
      const step = Math.max(1, Math.abs(diff) * Math.min(1, dt * 12));
      this.shown = diff > 0 ? Math.min(this.target, this.shown + step) : Math.max(this.target, this.shown - step);
      this.valueEl.textContent = fmt.format(Math.round(this.shown));
    });
  }
  set(v: number, animate = true) {
    if (v > this.target && animate) replayClass(this.valueEl, 'is-bump');
    this.target = v;
    if (!animate) { this.shown = v; this.valueEl.textContent = fmt.format(v); }
  }
  dispose() { this.stop(); }
}

/** Комбо: «COMBO x24», на росте — поп, на сбросе — тряска и гаснет. */
export class ComboBadge {
  readonly el: HTMLElement;
  private x: HTMLElement;
  private n = 0;
  constructor() {
    this.x = h('span.ah-combo__x', null, 'x0');
    this.el = h('div.ah-combo.is-hidden', null, h('div.ah-combo__text', null, 'COMBO ', this.x), h('div.ah-combo__line'));
  }
  set(n: number) {
    if (n === this.n) return;
    const broke = n < this.n;
    this.n = n;
    if (n >= 2) {
      this.x.textContent = `x${n}`;
      this.el.classList.remove('is-hidden', 'is-break');
      replayClass(this.el, 'is-pop');
    } else if (broke) {
      replayClass(this.el, 'is-break');
      setTimeout(() => { if (this.n < 2) this.el.classList.add('is-hidden'); }, 420);
    }
  }
}

const mmss = (s: number) => {
  s = Math.max(0, s);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** Прогресс песни: название, время, золотая полоса со светящимся бегунком. */
export class SongProgress {
  readonly el: HTMLElement;
  private title: HTMLElement;
  private time: HTMLElement;
  private fill: HTMLElement;
  private knob: HTMLElement;
  private shown = -1;
  private clock = '';
  constructor(title = '') {
    this.title = h('span', null, title);
    this.time = h('span.ah-progress__time', null, '00:00 / 00:00');
    this.fill = h('div.ah-progress__fill');
    this.knob = h('div.ah-progress__knob');
    this.el = h('div.ah-progress', null,
      h('div.ah-progress__meta', null, this.title, h('span.ah-progress__sep', null, '|'), this.time),
      h('div.ah-progress__track', null, this.fill, this.knob));
  }
  setTitle(t: string) { this.title.textContent = t; }
  set(pos: number, dur: number) {
    const p = dur > 0 ? Math.min(1, Math.max(0, pos / dur)) : 0;
    // Полоса сдвигается шагами в 1/2000 длины — меньше полпикселя, глазу не видно.
    const step = Math.round(p * 2000);
    if (step !== this.shown) {
      this.shown = step;
      this.fill.style.width = `${step / 20}%`;
      this.knob.style.left = `${step / 20}%`;
    }
    const text = `${mmss(pos)} / ${mmss(dur)}`;
    if (text !== this.clock) { this.clock = text; this.time.textContent = text; }
  }
}

const MIC_SVG = `<svg viewBox="0 0 26 34" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><rect x="7" y="2" width="12" height="20" rx="6" fill="currentColor" stroke="none"/><path d="M3 15a10 10 0 0 0 20 0M13 25v6M8 32h10"/></svg>`;

/** Уровень микрофона: 12 столбиков зелёный → жёлтый → красный, пружинит; подсказки «тихо / перегруз». */
export class MicMeter {
  readonly el: HTMLElement;
  private bars: HTMLElement[] = [];
  private hint: HTMLElement;
  private spring = new Spring(0, 260, 22);
  private peakHold = 0;
  private active = false;
  private wait = 0;
  private stop: () => void;
  constructor(count = 12) {
    const barsEl = h('div.ah-mic__bars');
    for (let i = 0; i < count; i++) { const b = h('div.ah-mic__bar'); this.bars.push(b); barsEl.append(b); }
    this.hint = h('div.ah-mic__hint');
    this.el = h('div.ah-mic.is-off', null, h('div.ah-mic__icon', { html: MIC_SVG }), barsEl, this.hint);
    this.stop = onFrame((dt) => {
      if (!this.active) return;
      const v = Math.max(0, this.spring.step(dt));
      this.peakHold = Math.max(v, this.peakHold - dt * 0.6);
      this.wait += dt;
      if (this.wait < STEP) return;
      this.wait = 0;
      const n = this.bars.length;
      this.bars.forEach((b, i) => {
        const on = i < Math.round(v * n) || i === Math.round(this.peakHold * n) - 1;
        const zone = i < n * 0.6 ? 'on-g' : i < n * 0.85 ? 'on-y' : 'on-r';
        const cls = 'ah-mic__bar' + (on ? ` ${zone}` : '');
        if (b.className !== cls) b.className = cls;
      });
    });
  }
  /** level — 0…1 по шкале, clipping — перегруз. */
  set(level: number, clipping = false) {
    if (!this.active) this.el.classList.remove('is-off');
    this.active = true;
    this.spring.target = level;
    if (clipping) replayClass(this.el, 'is-clip');
  }
  setHint(text: string | null) {
    if (this.hint.textContent === (text ?? '')) return;
    this.hint.textContent = text ?? '';
    this.el.classList.toggle('has-hint', !!text);
  }
  off() {
    if (!this.active) return;
    this.active = false;
    this.el.classList.add('is-off');
    this.spring.snap(0);
    this.peakHold = 0;
    this.setHint(null);
    this.bars.forEach(b => b.className = 'ah-mic__bar');
  }
  dispose() { this.stop(); }
}

/**
 * Тюнер-индикатор: дуга с рисками, ♭ слева, ♯ справа, нота сверху, стрелка на пружине.
 * В центре (±5 центов) стрелка и точка зелёные и светятся.
 */
export class TunerGauge {
  readonly el: HTMLElement;
  private needle: SVGLineElement;
  private dot: SVGCircleElement;
  private note: SVGTextElement;
  private spring = new Spring(0, 140, 14);
  private inTune = false;
  private angle = 0;
  private stop: () => void;
  constructor(size: 'mini' | 'big' = 'mini') {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '-100 -96 200 112');
    const mk = <T extends SVGElement>(tag: string, a: Record<string, string | number>) => {
      const e = document.createElementNS(NS, tag) as T;
      for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v));
      return e;
    };
    // дуга и риски
    const arc = mk<SVGPathElement>('path', { d: 'M -70 0 A 70 70 0 0 1 70 0', fill: 'none', stroke: 'rgba(255,255,255,.85)', 'stroke-width': 3, 'stroke-linecap': 'round' });
    svg.append(arc);
    for (let i = -4; i <= 4; i++) {
      const a = (i / 4) * (Math.PI / 2) * 0.9;
      const r1 = 70, r2 = i % 2 === 0 ? 56 : 62;
      svg.append(mk('line', { x1: Math.sin(a) * r1, y1: -Math.cos(a) * r1, x2: Math.sin(a) * r2, y2: -Math.cos(a) * r2, stroke: i === 0 ? 'var(--ok)' : 'rgba(255,255,255,.85)', 'stroke-width': i === 0 ? 3.5 : 2.5, 'stroke-linecap': 'round' }));
    }
    const flat = mk<SVGTextElement>('text', { x: -92, y: 12, fill: 'var(--ink)', 'font-size': 24, 'font-family': 'var(--font-ui)', 'font-weight': 600 });
    flat.textContent = '♭';
    const sharp = mk<SVGTextElement>('text', { x: 78, y: 12, fill: 'var(--ink)', 'font-size': 24, 'font-family': 'var(--font-ui)', 'font-weight': 600 });
    sharp.textContent = '#';
    this.note = mk<SVGTextElement>('text', { x: 0, y: -78, fill: 'var(--ink)', 'font-size': 26, 'font-family': 'var(--font-display)', 'font-weight': 800, 'text-anchor': 'middle' });
    this.note.textContent = '–';
    this.needle = mk<SVGLineElement>('line', { x1: 0, y1: 0, x2: 0, y2: -66, stroke: 'var(--ink-dim)', 'stroke-width': 4, 'stroke-linecap': 'round' });
    this.dot = mk<SVGCircleElement>('circle', { cx: 0, cy: 0, r: 8, fill: 'var(--ink-dim)' });
    svg.append(flat, sharp, this.note, this.needle, this.dot);
    this.el = h(`div.ah-tuner${size === 'big' ? '.ah-tuner--big' : ''}`, null, svg);
    this.stop = onFrame((dt) => {
      if (this.spring.target === this.spring.value && this.spring.velocity === 0) return;
      if (Math.abs(this.spring.target - this.spring.value) < .01 && Math.abs(this.spring.velocity) < .01) this.spring.snap(this.spring.target);
      const c = this.spring.step(dt);
      const a = Math.max(-1, Math.min(1, c / 50)) * 81;
      // стрелка длиной 66 единиц: четверть градуса — это меньше трети пикселя на её конце
      const still = this.spring.target === this.spring.value && this.spring.velocity === 0;
      if (Math.abs(a - this.angle) < 0.25 && !still) return;
      this.angle = a;
      this.needle.setAttribute('transform', `rotate(${a.toFixed(2)})`);
    });
  }
  /** cents — отклонение (−50…+50), null — нет звука. */
  set(note: string | null, cents: number | null) {
    this.note.textContent = note ?? '–';
    if (cents == null) { this.spring.target = 0; this.paint(false, true); return; }
    this.spring.target = cents;
    this.paint(Math.abs(cents) <= 5, false);
  }
  private paint(inTune: boolean, idle: boolean) {
    const col = idle ? 'var(--ink-dim)' : inTune ? 'var(--ok)' : Math.abs(this.spring.target) < 20 ? 'var(--warn)' : 'var(--bad)';
    this.needle.setAttribute('stroke', col);
    this.dot.setAttribute('fill', col);
    this.dot.style.filter = inTune ? 'drop-shadow(0 0 8px var(--ok))' : 'none';
    this.needle.style.filter = inTune ? 'drop-shadow(0 0 6px var(--ok))' : 'none';
    this.inTune = inTune;
  }
  dispose() { this.stop(); }
}
