// «Карта песни»: вся партия одной полоской — шесть струн, точка на каждую ноту полного чарта (hard).
// Ноты, которые остались на выбранном уровне, горят; убранные остаются приглушёнными.
import type { Chart, LevelName } from '../../game/chart';
import { clamp } from '../theme/anim';

interface Dot { x: number; row: number; len: number; keep: Record<LevelName, boolean>; k: number; chord: boolean }

const COLORS: Record<LevelName, [string, string]> = {
  easy: ['#7dffb5', 'rgba(61,240,138,0.9)'],
  medium: ['#b9ecff', 'rgba(70,198,255,0.9)'],
  hard: ['#ffe9a0', 'rgba(255,170,30,0.95)'],
};

export class SongMap {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dots: Dot[] = [];
  private level: LevelName = 'hard';
  private changedAt = -1e9;
  private dur = 1;
  readonly marker = document.createElement('i');
  private markerX = -1;
  private painted = false;
  private w = 0; private h = 0; private dpr = 1;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.marker.hidden = true;
    this.marker.className = 'sg-marker';
    this.canvas.className = 'sg-map__canvas';
    this.ctx = this.canvas.getContext('2d')!;
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    // размер берём до масштабирования карточки: clientWidth не зависит от transform
    this.w = this.canvas.clientWidth || r.width; this.h = this.canvas.clientHeight || r.height;
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.painted = false;
    this.canvas.width = Math.max(1, Math.round(this.w * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.h * this.dpr));
  }

  setSong(chart: Chart | null, duration: number, level: LevelName, now: number) {
    this.dots = [];
    this.dur = Math.max(1, duration);
    this.level = level;
    this.changedAt = now;
    this.painted = false;
    if (!chart) return;
    const key = (t: number, s: number) => `${t.toFixed(3)}|${s}`;
    const kept = { easy: new Set<string>(), medium: new Set<string>() };
    for (const l of ['easy', 'medium'] as const) for (const ev of chart.levels[l]) for (const n of ev.notes) kept[l].add(key(ev.t, n.string));
    for (const ev of chart.levels.hard) for (const n of ev.notes) {
      const k = key(ev.t, n.string);
      this.dots.push({ x: ev.t / this.dur, row: n.string - 1, len: ev.dur / this.dur, chord: ev.notes.length > 1,
        keep: { hard: true, medium: kept.medium.has(k), easy: kept.easy.has(k) }, k: 0 });
    }
  }

  setLevel(level: LevelName, now: number) {
    if (level === this.level) return;
    this.level = level;
    this.changedAt = now;
    this.painted = false;
  }

  /** Бегунок: доля песни 0…1, меньше нуля — спрятать. */
  setHead(p: number) {
    // Двигаем только бегунок. Под ним остаётся готовый кадр карты песни.
    const x = p < 0 ? -1 : Math.round(10 + clamp(p, 0, 1) * (this.w - 20));
    if (x === this.markerX) return;
    this.markerX = x;
    this.marker.hidden = x < 0;
    this.marker.style.transform = `translateX(${x}px)`;
  }

  draw(now: number, dt: number) {
    if (this.painted) return;
    const { ctx, w, h } = this;
    if (w < 2) { this.resize(); if (this.w < 2) return; }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const padX = 10, padY = 9, rowH = (h - padY * 2) / 5;
    const X = (p: number) => padX + p * (w - padX * 2);
    ctx.lineWidth = 1;
    for (let r = 0; r < 6; r++) {
      const y = padY + r * rowH;
      ctx.strokeStyle = 'rgba(200,220,255,0.13)';
      ctx.beginPath(); ctx.moveTo(padX, y); ctx.lineTo(w - padX, y); ctx.stroke();
    }
    // волна слева направо после смены уровня: точки зажигаются и гаснут по очереди
    const age = now - this.changedAt;
    const [hi, glow] = COLORS[this.level];
    const dim: Dot[] = [], lit: Dot[] = [];
    for (const d of this.dots) {
      const target = d.keep[this.level] ? 1 : 0;
      if (age > 1.15) d.k = target;
      else if (age > d.x * 0.55) d.k += (target - d.k) * clamp(dt * 12, 0, 1);
      (d.k > 0.5 ? lit : dim).push(d);
    }
    ctx.fillStyle = 'rgba(190,170,240,1)';
    for (const d of dim) {
      ctx.globalAlpha = 0.16 + 0.5 * d.k;
      ctx.fillRect(X(d.x) - 1, padY + d.row * rowH - 1, 2, 2);
    }
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.shadowColor = glow; ctx.shadowBlur = 6;
    ctx.fillStyle = hi;
    for (const d of lit) {
      const x = X(d.x), y = padY + d.row * rowH, r = (d.chord ? 1.7 : 2.3) * (0.6 + 0.4 * d.k);
      const tail = Math.min(d.len * (w - padX * 2) * 0.8, 26);
      ctx.globalAlpha = 0.35 * d.k;
      if (tail > 5) ctx.fillRect(x, y - 0.75, tail, 1.5);
      ctx.globalAlpha = d.k;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    this.painted = age > 1.15;
  }
}
