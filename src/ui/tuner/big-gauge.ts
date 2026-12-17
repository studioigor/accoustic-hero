// Большой неоновый тюнер: дуга −50…+50 центов, зелёная зона ±5, стрелка на пружине
// со шлейфом, риски подсвечиваются рядом со стрелкой, нота в центре «перещёлкивается».
import { h } from '../theme/dom';
import { Spring, onFrame, replayClass } from '../theme/anim';

const NS = 'http://www.w3.org/2000/svg';
const R = 220;              // радиус дуги
const SPAN = 62;            // ±градусов на ±50 центов
const IN_TUNE = 5;

function mk<T extends SVGElement>(tag: string, a: Record<string, string | number> = {}, cls?: string): T {
  const e = document.createElementNS(NS, tag) as T;
  for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v));
  if (cls) e.setAttribute('class', cls);
  return e;
}
const polar = (deg: number, r: number) => {
  const a = (deg * Math.PI) / 180;
  return [Math.sin(a) * r, -Math.cos(a) * r] as const;
};
const arcPath = (d0: number, d1: number, r: number) => {
  const [x0, y0] = polar(d0, r), [x1, y1] = polar(d1, r);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${Math.abs(d1 - d0) > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};
const centsToDeg = (c: number) => (Math.max(-50, Math.min(50, c)) / 50) * SPAN;

export interface GaugeState { name: string | null; cents: number | null; hz: number | null; stable: boolean }

export class BigGauge {
  readonly el: HTMLElement;
  private needle: SVGGElement;
  private ghosts: SVGGElement[] = [];
  private ticks: { el: SVGLineElement; deg: number; major: boolean }[] = [];
  private zone: SVGPathElement;
  private noteEl: HTMLElement;
  private noteLetter: HTMLElement;
  private noteAcc: HTMLElement;
  private noteOct: HTMLElement;
  private centsEl: HTMLElement;
  private hzEl: HTMLElement;
  private hintEl: HTMLElement;
  private ring: HTMLElement;
  private spring = new Spring(0, 160, 15);
  private trail: number[] = [0, 0, 0, 0];
  private state: GaugeState = { name: null, cents: null, hz: null, stable: false };
  private shownName: string | null = null;
  private inTune = false;
  private idleT = 0;
  private stop: () => void;

  constructor() {
    const svg = mk<SVGSVGElement>('svg', { viewBox: '-270 -262 540 300' }, 'tn-svg');
    const defs = mk('defs');
    defs.innerHTML = `
      <linearGradient id="tnArc" x1="0" x2="1" y1="0" y2="0">
        <stop offset="0" stop-color="#ff3620"/><stop offset="0.38" stop-color="#ffb845"/>
        <stop offset="0.5" stop-color="#ffffff"/><stop offset="0.62" stop-color="#ffb845"/><stop offset="1" stop-color="#5deedd"/>
      </linearGradient>
      <linearGradient id="tnNeedle" x1="0" x2="0" y1="1" y2="0">
        <stop offset="0" stop-color="currentColor" stop-opacity="0.15"/><stop offset="0.55" stop-color="currentColor"/><stop offset="1" stop-color="#fff"/>
      </linearGradient>
      <filter id="tnGlow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
      <filter id="tnBlur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="14"/></filter>`;
    svg.append(defs);

    // подложка-полукруг: тёмное стекло, чтобы стрелка читалась на любой сцене
    svg.append(mk('path', { d: `${arcPath(-90, 90, R + 34)} L 0 0 Z` }, 'tn-dish'));
    // свечение и сама дуга
    svg.append(mk('path', { d: arcPath(-SPAN - 6, SPAN + 6, R) }, 'tn-arc-glow'));
    svg.append(mk('path', { d: arcPath(-SPAN - 6, SPAN + 6, R) }, 'tn-arc'));
    // зелёная зона ±5 центов
    this.zone = mk<SVGPathElement>('path', { d: arcPath(centsToDeg(-IN_TUNE), centsToDeg(IN_TUNE), R) }, 'tn-zone');
    svg.append(this.zone);

    // риски через 5 центов, подписи на 0, ±25, ±50
    for (let c = -50; c <= 50; c += 5) {
      const deg = centsToDeg(c);
      const major = c % 25 === 0;
      const [x1, y1] = polar(deg, R - 12), [x2, y2] = polar(deg, R - (major ? 40 : 26));
      const t = mk<SVGLineElement>('line', { x1, y1, x2, y2 }, `tn-tick${major ? ' is-major' : ''}${c === 0 ? ' is-zero' : ''}`);
      svg.append(t);
      this.ticks.push({ el: t, deg, major });
      if (major) {
        const [lx, ly] = polar(deg, R - 62);
        const txt = mk<SVGTextElement>('text', { x: lx, y: ly + 6 }, 'tn-tick-label');
        txt.textContent = c === 0 ? '0' : c > 0 ? `+${c}` : `${c}`;
        svg.append(txt);
      }
    }
    const [fx, fy] = polar(-SPAN - 14, R + 8), [sx, sy] = polar(SPAN + 14, R + 8);
    const flat = mk<SVGTextElement>('text', { x: fx - 10, y: fy + 12 }, 'tn-acc'); flat.textContent = '♭';
    const sharp = mk<SVGTextElement>('text', { x: sx - 6, y: sy + 12 }, 'tn-acc'); sharp.textContent = '♯';
    svg.append(flat, sharp);

    // шлейф стрелки (движение) и сама стрелка
    const needleShape = () => {
      const g = mk<SVGGElement>('g');
      g.append(mk('path', { d: `M -5 0 L -1.6 ${-(R - 8)} L 1.6 ${-(R - 8)} L 5 0 Z`, fill: 'url(#tnNeedle)' }));
      return g;
    };
    for (let i = 0; i < 4; i++) {
      const g = needleShape();
      g.setAttribute('class', 'tn-ghost');
      g.style.opacity = String(0.22 - i * 0.05);
      this.ghosts.push(g); svg.append(g);
    }
    this.needle = needleShape();
    this.needle.setAttribute('class', 'tn-needle');
    this.needle.setAttribute('filter', 'url(#tnGlow)');
    svg.append(this.needle);
    svg.append(mk('circle', { cx: 0, cy: 0, r: 15 }, 'tn-pivot-ring'));
    svg.append(mk('circle', { cx: 0, cy: 0, r: 8 }, 'tn-pivot'));

    this.noteLetter = h('span.tn-note__letter', null, '–');
    this.noteAcc = h('span.tn-note__acc');
    this.noteOct = h('span.tn-note__oct');
    this.noteEl = h('div.tn-note', null, this.noteLetter, this.noteAcc, this.noteOct);
    this.centsEl = h('div.tn-cents', null, '');
    this.hzEl = h('div.tn-hz', null, '');
    this.hintEl = h('div.tn-hint', null, 'Сыграй открытую струну');
    this.ring = h('div.tn-ring');
    this.el = h('div.tn-gauge.is-idle', null, svg, this.ring, this.noteEl,
      h('div.tn-readout', null, this.centsEl, this.hzEl), this.hintEl);

    this.stop = onFrame((dt) => this.frame(dt));
  }

  set(s: GaugeState) {
    this.state = s;
    const idle = s.cents == null;
    this.el.classList.toggle('is-idle', idle);
    this.el.classList.toggle('is-unstable', !idle && !s.stable);
    if (!idle) this.spring.target = s.cents!;
    if (s.name !== this.shownName && s.name) {
      const m = /^([A-G])(#?)(-?\d+)$/.exec(s.name);
      this.noteLetter.textContent = m ? m[1] : s.name;
      this.noteAcc.textContent = m && m[2] ? '♯' : '';
      this.noteOct.textContent = m ? m[3] : '';
      replayClass(this.noteEl, 'is-swap');
      this.shownName = s.name;
    }
    if (idle) {
      this.centsEl.textContent = '';
      this.hzEl.textContent = '';
    } else {
      const c = Math.round(s.cents!);
      this.centsEl.textContent = `${c > 0 ? '+' : c < 0 ? '−' : '±'}${Math.abs(c)} ¢`;
      this.hzEl.textContent = s.hz ? `${s.hz.toFixed(1)} Гц` : '';
    }
    const inTune = !idle && s.stable && Math.abs(s.cents!) <= IN_TUNE;
    if (inTune && !this.inTune) replayClass(this.ring, 'is-burst');
    this.inTune = inTune;
    const a = idle ? 0 : Math.abs(s.cents!);
    // цвет — по центам (и на затухании), а свечение и «вспышка» — только когда нота держится уверенно
    const tone = idle ? 'idle' : a <= IN_TUNE ? 'ok' : a < 20 ? 'warn' : 'bad';
    this.el.dataset.tone = tone;
    this.el.classList.toggle('is-intune', inTune);
  }

  /** Подсказка под стрелкой (например «Подтяни струну»). */
  hint(text: string) { this.hintEl.textContent = text; }

  private frame(dt: number) {
    if (this.state.cents == null) {
      // без звука стрелка тихо «дышит» у нуля
      this.idleT += dt;
      this.spring.target = Math.sin(this.idleT * 0.9) * 3;
    }
    const c = this.spring.step(dt);
    const deg = centsToDeg(c);
    this.trail.unshift(deg); this.trail.length = this.ghosts.length;
    this.needle.setAttribute('transform', `rotate(${deg.toFixed(2)})`);
    this.ghosts.forEach((g, i) => g.setAttribute('transform', `rotate(${(this.trail[i] ?? deg).toFixed(2)})`));
    const live = this.state.cents != null;
    for (const t of this.ticks) {
      const d = Math.abs(t.deg - deg);
      const k = live ? Math.max(0, 1 - d / 14) : 0;
      t.el.style.opacity = String((t.major ? 0.75 : 0.45) + k * 0.55);
      t.el.style.strokeWidth = String((t.major ? 3.5 : 2.4) + k * 2.2);
    }
  }

  dispose() { this.stop(); }
}
