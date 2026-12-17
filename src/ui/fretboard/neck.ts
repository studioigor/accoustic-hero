// Гриф гитары на Canvas 2D: лады 0…12 с настоящей «сжимающейся» шириной (каждый следующий лад
// в 2^(1/12) раз уже), инкрустации, шесть струн разной толщины, подписи e B G D A E как в концепте.
//
// show(midi) — подсветить ВСЕ места на грифе, где берётся эта нота: одна высота —
// до пяти мест, по звуку их не различить. Плашки выпрыгивают на пружине, от каждой —
// кольцо, звучащая часть струны (от лада до подставки) дрожит и светится, места соединены пунктиром.
import { drawNotePill, type LaneLayout, type PillKind } from '../theme/lane-paint';
import { MAX_FRET, STRING_LABELS, positionsOf } from '../../game/music';
import { clamp, easeOutBack, easeOutCubic } from '../theme/anim';

interface Mark { string: number; fret: number; born: number; delay: number }
interface Lit { midi: number; marks: Mark[]; born: number; fade: number | null }
interface Ripple { x: number; y: number; born: number; hue: number }

const INLAYS = [3, 5, 7, 9];
const STRING_W = [1.3, 1.7, 2.2, 2.8, 3.4, 4.1]; // толщина струн 1…6, px

export class Neck {
  readonly el: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private w = 0; private h = 0; private dpr = 1;
  private lit: Lit[] = [];
  private ripples: Ripple[] = [];
  private pluck = new Map<number, { born: number; x: number; amp: number }>(); // струна → дрожь
  private sustain = false;
  flip = false;

  constructor() {
    this.el = document.createElement('canvas');
    this.el.className = 'fb-neck';
    this.ctx = this.el.getContext('2d')!;
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.w = r.width; this.h = r.height;
    this.el.width = Math.round(this.w * this.dpr);
    this.el.height = Math.round(this.h * this.dpr);
  }

  // ───────── геометрия ─────────
  private get labelW() { return Math.max(44, this.h * 0.14); }
  private get openW() { return Math.max(46, this.w * 0.05); }
  private get nutX() { return this.labelW + this.openW; }
  private get endX() { return this.w - 14; }
  private get top() { return this.h * 0.1; }
  private get gap() { return (this.h * 0.68) / 5; }

  /** x проволоки лада k (0 — порожек). */
  fretLineX(k: number) {
    const L = this.endX - this.nutX;
    return this.nutX + (L * (1 - Math.pow(2, -k / 12))) / (1 - Math.pow(2, -MAX_FRET / 12));
  }
  /** x центра лада f (0 — открытая струна, слева от порожка). */
  fretX(f: number) {
    if (f === 0) return this.labelW + this.openW * 0.5;
    return (this.fretLineX(f - 1) + this.fretLineX(f)) / 2;
  }
  stringY(s: number) { return this.top + (this.flip ? 6 - s : s - 1) * this.gap; }
  /** Экранная точка места (для искр снаружи). */
  pointOf(string: number, fret: number) {
    const r = this.el.getBoundingClientRect();
    return { x: r.left + this.fretX(fret), y: r.top + this.stringY(string) };
  }

  // ───────── события ─────────
  /** Новая нота: зажечь все её места. t — время кадра (сек). */
  show(midi: number, t: number) {
    for (const l of this.lit) if (l.fade == null) l.fade = t;
    const pos = positionsOf(midi);
    // порядок появления — от нижней позиции к верхней: волна бежит по грифу
    pos.sort((a, b) => a.fret - b.fret);
    const marks = pos.map((p, i) => ({ ...p, born: t, delay: i * 0.045 }));
    this.lit.push({ midi, marks, born: t, fade: null });
    for (const m of marks) {
      const x = this.fretX(m.fret), y = this.stringY(m.string);
      this.ripples.push({ x, y, born: t + m.delay, hue: 40 });
      this.pluck.set(m.string, { born: t + m.delay, x, amp: 1 });
    }
    this.sustain = true;
    return pos;
  }
  /** Нота ещё звучит (true) или затихла (false) — от этого зависит, гаснут ли плашки. */
  setSustain(on: boolean, t: number) {
    // свежая нота держится золотой хотя бы 0,45 с, даже если трекер на кадрах уже слышит другое (легато, бенд)
    if (!on) for (const l of this.lit) if (l.fade == null && t - l.born > 0.45) l.fade = t + 0.25;
    this.sustain = on;
  }
  /** Отклонённая атака (стук, скрип): серая волна по корпусу. */
  knock(t: number) {
    this.ripples.push({ x: this.w * 0.62, y: this.top + this.gap * 2.5, born: t, hue: -1 });
  }
  clear() { this.lit = []; this.ripples = []; this.pluck.clear(); }

  // ───────── кадр ─────────
  draw(t: number) {
    const { ctx, w, h } = this;
    if (!w) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.lit = this.lit.filter((l) => l.fade == null || t - l.fade < 0.6);
    this.ripples = this.ripples.filter((r) => t - r.born < 0.9);

    const y0 = this.stringY(this.flip ? 6 : 1) - this.gap * 0.55;
    const y1 = this.stringY(this.flip ? 1 : 6) + this.gap * 0.55;
    const active = this.lit.find((l) => l.fade == null) ?? null;
    const activeFrets = new Set(active?.marks.map((m) => m.fret) ?? []);

    // накладка грифа: тёмный палисандр с фиолетовым отливом
    ctx.save();
    const bx = this.nutX - 4, bw = this.endX - bx;
    const wood = ctx.createLinearGradient(0, y0, 0, y1);
    wood.addColorStop(0, '#2a1630'); wood.addColorStop(0.5, '#1c0e24'); wood.addColorStop(1, '#130a1c');
    ctx.shadowColor = 'rgba(183,124,255,0.35)'; ctx.shadowBlur = 24;
    roundRect(ctx, bx, y0, bw, y1 - y0, 10);
    ctx.fillStyle = wood; ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(226,198,255,0.25)'; ctx.lineWidth = 1.5; ctx.stroke();
    // волокна
    ctx.globalAlpha = 0.07; ctx.strokeStyle = '#e8c9ff'; ctx.lineWidth = 1;
    for (let i = 0; i < 16; i++) {
      const yy = y0 + ((i * 37) % 100) / 100 * (y1 - y0);
      ctx.beginPath(); ctx.moveTo(bx, yy);
      ctx.bezierCurveTo(bx + bw * 0.3, yy + 3, bx + bw * 0.6, yy - 3, bx + bw, yy + 1); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    // подсветка ладов текущей ноты — столбы света
    if (active) {
      const k = easeOutCubic(clamp((t - active.born) / 0.25, 0, 1));
      for (const f of activeFrets) {
        if (f === 0) continue;
        const xa = this.fretLineX(f - 1), xb = this.fretLineX(f);
        const g = ctx.createLinearGradient(0, y0, 0, y1);
        g.addColorStop(0, 'rgba(255,201,61,0)'); g.addColorStop(0.5, `rgba(255,201,61,${0.16 * k})`); g.addColorStop(1, 'rgba(255,201,61,0)');
        ctx.fillStyle = g; ctx.fillRect(xa, y0, xb - xa, y1 - y0);
      }
    }

    // инкрустации
    const midY = (y0 + y1) / 2;
    const inlay = (x: number, y: number, on: boolean) => {
      ctx.save();
      ctx.shadowColor = on ? 'rgba(255,201,61,0.9)' : 'rgba(183,124,255,0.6)';
      ctx.shadowBlur = on ? 16 : 8;
      ctx.fillStyle = on ? '#ffe7a0' : 'rgba(226,198,255,0.35)';
      ctx.beginPath(); ctx.arc(x, y, Math.max(4, this.gap * 0.14), 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    };
    for (const f of INLAYS) inlay(this.fretX(f), midY, activeFrets.has(f));
    inlay(this.fretX(12), midY - this.gap, activeFrets.has(12));
    inlay(this.fretX(12), midY + this.gap, activeFrets.has(12));

    // проволоки ладов и порожек
    for (let k = 0; k <= MAX_FRET; k++) {
      const x = this.fretLineX(k);
      ctx.save();
      if (k === 0) {
        const ng = ctx.createLinearGradient(x - 5, 0, x + 5, 0);
        ng.addColorStop(0, '#d9d1c2'); ng.addColorStop(1, '#8f8778');
        ctx.fillStyle = ng; ctx.shadowColor = 'rgba(255,240,200,0.4)'; ctx.shadowBlur = 8;
        ctx.fillRect(x - 5, y0, 8, y1 - y0);
      } else {
        const g = ctx.createLinearGradient(x - 1.5, 0, x + 1.5, 0);
        g.addColorStop(0, '#6d6a80'); g.addColorStop(0.5, '#e9e6ff'); g.addColorStop(1, '#6d6a80');
        ctx.fillStyle = g; ctx.globalAlpha = 0.85;
        ctx.fillRect(x - 1.5, y0 + 2, 3, y1 - y0 - 4);
      }
      ctx.restore();
    }

    // номера ладов под грифом
    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let f = 0; f <= MAX_FRET; f++) {
      const on = activeFrets.has(f);
      ctx.font = `${on ? 800 : 600} ${Math.round(this.gap * (on ? 0.46 : 0.36))}px Rubik, Inter, sans-serif`;
      ctx.fillStyle = on ? '#ffd66b' : 'rgba(185,172,214,0.7)';
      if (on) { ctx.shadowColor = 'rgba(255,170,30,0.9)'; ctx.shadowBlur = 10; } else ctx.shadowBlur = 0;
      ctx.fillText(String(f), this.fretX(f), y1 + this.gap * 0.18);
    }
    ctx.restore();

    // струны: звучащая часть дрожит от лада до подставки (за правым краем)
    for (let s = 1; s <= 6; s++) {
      const y = this.stringY(s);
      const p = this.pluck.get(s);
      const age = p ? t - p.born : 99;
      const amp = p && age >= 0 ? p.amp * Math.exp(-age * 3.2) * Math.max(3, this.gap * 0.09) : 0;
      const glow = amp > 0.3 ? clamp(amp / 4, 0, 1) : 0;
      ctx.save();
      ctx.lineCap = 'round';
      const wire = s >= 4 ? '#e4d2b0' : '#dfe8ff'; // басовые — бронзовая обмотка
      ctx.strokeStyle = wire;
      ctx.lineWidth = STRING_W[s - 1];
      ctx.shadowColor = glow ? 'rgba(255,201,61,0.95)' : 'rgba(150,120,255,0.55)';
      ctx.shadowBlur = 6 + glow * 16;
      ctx.beginPath();
      ctx.moveTo(this.labelW + 4, y);
      if (amp > 0.05 && p) {
        // покой до лада, стоячая волна от лада до края
        ctx.lineTo(p.x, y);
        const L = this.w - p.x, steps = 48;
        for (let i = 1; i <= steps; i++) {
          const u = i / steps;
          const yy = y + Math.sin(u * Math.PI) * Math.sin(age * 70 + s) * amp;
          ctx.lineTo(p.x + u * L, yy);
        }
      } else ctx.lineTo(this.w, y);
      ctx.stroke();
      if (glow && p) { // золотой отсвет поверх звучащей части
        ctx.strokeStyle = `rgba(255,214,107,${0.55 * glow})`;
        ctx.lineWidth = STRING_W[s - 1] + 1.5;
        ctx.beginPath(); ctx.moveTo(p.x, y); ctx.lineTo(this.w, y); ctx.stroke();
      }
      ctx.restore();
      if (p && age > 3) this.pluck.delete(s);
    }

    // подписи струн — кружки как в концепте
    ctx.save();
    for (let s = 1; s <= 6; s++) {
      const y = this.stringY(s), x = this.labelW * 0.5, r = Math.min(this.gap * 0.36, 17);
      const on = !!active?.marks.some((m) => m.string === s);
      ctx.fillStyle = on ? 'rgba(255,201,61,0.18)' : 'rgba(20,10,42,0.6)';
      ctx.strokeStyle = on ? '#ffd66b' : 'rgba(226,198,255,0.5)';
      ctx.lineWidth = 1.5;
      if (on) { ctx.shadowColor = 'rgba(255,170,30,0.8)'; ctx.shadowBlur = 10; }
      roundRect(ctx, x - r * 1.05, y - r, r * 2.1, r * 2, r * 0.7);
      ctx.fill(); ctx.stroke(); ctx.shadowBlur = 0;
      ctx.fillStyle = on ? '#fff3c4' : '#f2ecff';
      ctx.font = `600 ${Math.round(r * 1.1)}px Inter, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(STRING_LABELS[s - 1], x, y + 1);
    }
    ctx.restore();

    // кольца
    for (const r of this.ripples) {
      const a = t - r.born; if (a < 0) continue;
      const k = a / 0.9;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = r.hue < 0 ? `rgba(200,190,220,${0.5 * (1 - k)})` : `rgba(255,201,61,${0.85 * (1 - k)})`;
      ctx.lineWidth = r.hue < 0 ? 2 : 3 * (1 - k) + 0.5;
      ctx.beginPath();
      const R = r.hue < 0 ? 20 + easeOutCubic(k) * this.w * 0.35 : 10 + easeOutCubic(k) * this.gap * 1.6;
      if (r.hue < 0) ctx.ellipse(r.x, r.y, R, R * 0.35, 0, 0, Math.PI * 2); else ctx.arc(r.x, r.y, R, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // пунктир между местами одной ноты и плашки
    const L: LaneLayout = { x0: 0, x1: w, hitX: 0, top: this.top, gap: this.gap, flip: this.flip, pxPerSec: 0, pill: Math.round(this.gap * 0.66) };
    for (const l of this.lit) {
      const fadeK = l.fade == null ? 1 : clamp(1 - (t - l.fade) / 0.6, 0, 1);
      const isActive = l.fade == null;
      if (isActive && l.marks.length > 1) {
        const pts = [...l.marks].sort((a, b) => a.string - b.string).map((m) => [this.fretX(m.fret), this.stringY(m.string)] as const);
        const k = clamp((t - l.born) / 0.35, 0, 1);
        ctx.save();
        ctx.setLineDash([6, 7]); ctx.lineDashOffset = -t * 30;
        ctx.strokeStyle = `rgba(255,214,107,${0.55 * k})`; ctx.lineWidth = 2;
        ctx.shadowColor = 'rgba(255,170,30,0.8)'; ctx.shadowBlur = 8;
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
        ctx.restore();
      }
      for (const m of l.marks) {
        const a = t - m.born - m.delay;
        if (a < 0) continue;
        const pop = easeOutBack(clamp(a / 0.32, 0, 1));
        const kind: PillKind = isActive ? 'gold' : 'violet';
        const flash = isActive ? Math.max(0, 1 - a / 0.35) : 0;
        const breathe = isActive && this.sustain ? 1 + Math.sin(t * 6 + m.string) * 0.03 : 1;
        drawNotePill(ctx, L, this.fretX(m.fret), this.stringY(m.string), m.fret, kind, {
          scale: pop * breathe * (isActive ? 1 : 0.85 + 0.15 * fadeK), alpha: fadeK, flash,
        });
      }
    }
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
