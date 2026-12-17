import type { ChartEvent } from '../../game/chart';
import { noteName } from '../../game/music';
import { clamp, easeOutBack, easeOutCubic } from '../theme/anim';
import { Sparks, badge, stringColor, drawFrets, drawHitLine, drawLaneBacking, drawNotePill, drawStringGlow, drawStrings, forgetPillSprites, laneLayout, warmPillSprite, stringY, type LaneLayout } from '../theme/lane-paint';

/** Что ленте нужно от решения судьи (совпадает по полям с Judgment из src/game/judge.ts). */
export interface ChordLaneJudgment {
  index: number;
  grade: 'perfect' | 'good' | 'miss' | 'wrong';
  hit: boolean;
  deltaMs: number | null;
  playedMidi: number | null;
  chord?: { need: number; of: number; found: number[]; missing: number[] };
}

interface Popup { text: string; sub: string; color: string; x: number; y: number; born: number; image?: HTMLCanvasElement; pad?: number }
interface Tick { ms: number; born: number; hit: boolean }

const GRADE: Record<ChordLaneJudgment['grade'], { text: string; color: string }> = {
  perfect: { text: 'PERFECT', color: '#ffcf4c' },
  good: { text: 'GOOD', color: '#58e6ce' },
  miss: { text: 'MISS', color: '#ff7d73' },
  wrong: { text: 'НЕ ТОТ АККОРД', color: '#ff7d73' },
};

/** Повтор того же аккорда, что и в прошлом событии, — рисуем компактно планкой. */
export function isRepeat(events: ChartEvent[], i: number): boolean {
  if (i === 0) return false;
  const a = events[i], b = events[i - 1];
  if (a.notes.length < 2 || b.notes.length < 2 || (a.name ?? '') !== (b.name ?? '') || a.dur >= 1) return false;
  // У аккорда из импортированной песни имени может не быть — тогда «тот же» = те же лады на общих струнах
  if (!a.name) {
    const prev = new Map(b.notes.map((n) => [n.string, n.fret]));
    let common = 0;
    for (const n of a.notes) { if (!prev.has(n.string)) continue; if (prev.get(n.string) !== n.fret) return false; common++; }
    if (common < 2) return false;
  }
  return a.t - b.t < 1.4;
}

export class ChordLane {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1; private w = 0; private h = 0;
  private low = false;
  // Гриф и струны от кадра к кадру не меняются: рисуем их один раз в свои холсты и дальше только копируем.
  // Раньше каждый кадр заново заливал десяток градиентов на всю ширину экрана.
  private wood?: HTMLCanvasElement;
  private wires?: HTMLCanvasElement;
  private wiresFlip = false;
  events: ChartEvent[] = [];
  private repeat: boolean[] = [];
  private verdicts = new Map<number, { j: ChordLaneJudgment; at: number }>();
  private popups: Popup[] = [];
  private ticks: Tick[] = [];
  private glow = [0, 0, 0, 0, 0, 0];
  private redGlow = [0, 0, 0, 0, 0, 0];
  /** волна по струнам после удара: время начала по струне */
  private waves: { s: number; at: number; hit: boolean; done?: boolean }[] = [];
  private hitFlash = 0;
  private meanSpring = { v: 0, vel: 0 };
  readonly sparks = new Sparks();
  flip = false;
  windowMs = 100;
  pxPerSec = 340;
  showMeter = true;
  showPopups = true;
  private interval = 0;
  private beatZero = 0;
  look = { trails: 0, popupTop: false, meterBottom: false, backing: 1 };
  L: LaneLayout;

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'pl-lane';
    parent.append(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.L = laneLayout(1, 1);
    this.resize();
    // подписи струн рисуются шрифтом игры: если он догрузился позже, слой струн надо перерисовать
    document.fonts?.addEventListener?.('loadingdone', this.reface);
  }

  private forget = () => { this.wood = this.wires = undefined; };
  private reface = () => { this.forget(); forgetPillSprites(); };

  /** Холст для неподвижного слоя: полоса ленты от top до низа экрана в пикселях экрана. */
  private layer(top: number, paint: (c: CanvasRenderingContext2D) => void) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(this.w * this.dpr);
    canvas.height = Math.max(1, Math.round((this.h - top) * this.dpr));
    const c = canvas.getContext('2d')!;
    c.scale(this.dpr, this.dpr);
    c.translate(0, -top);
    paint(c);
    return canvas;
  }

  resize() {
    const low = this.look.backing >= 1;
    const dpr = Math.min(low ? 1 : 2, devicePixelRatio || 1);
    const width = Math.round(innerWidth * dpr), height = Math.round(innerHeight * dpr);
    // Смена размера холста пересоздаёт его буфер в видеопамяти. Если ничего не изменилось, холст не трогаем:
    // раньше это случалось на первом кадре каждой песни.
    const same = low === this.low && dpr === this.dpr && this.w === innerWidth && this.h === innerHeight
      && this.canvas.width === width && this.canvas.height === height;
    this.low = low; this.dpr = dpr;
    this.w = innerWidth; this.h = innerHeight;
    if (!same) {
      this.forget();
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.L = this.layout();
  }

  /** Верх полосы, которую занимают неподвижные слои. */
  private bandTop(L: LaneLayout) { return Math.max(0, Math.floor(L.top - 1.6 * L.gap)); }

  /** Гриф и струны: рисуются один раз, дальше копируются. */
  private still(L: LaneLayout) {
    const top = this.bandTop(L);
    this.wood ??= this.layer(top, (c) => drawLaneBacking(c, L, this.w, this.h, this.low ? 1 : this.look.backing));
    if (this.wires && this.wiresFlip !== L.flip) this.wires = undefined;
    this.wiresFlip = L.flip;
    this.wires ??= this.layer(top, (c) => drawStrings(c, L));
  }

  /**
   * Подготовить ленту до старта песни, пока идёт загрузка: неподвижные слои и картинки плашек всех нот.
   * Иначе всё это рисуется на первых кадрах песни, и они выходят с задержкой.
   */
  warm() {
    if (this.low !== (this.look.backing >= 1)) this.resize();
    const L = (this.L = this.layout());
    this.still(L);
    for (const ev of this.events) for (const n of ev.notes) warmPillSprite(L, n.fret, n.string);
  }

  private layout() {
    const L = laneLayout(this.w, this.h, this.flip, this.pxPerSec);
    // На небольших экранах оставляем запас для чтения табулатуры и для частых ударов.
    L.pxPerSec = Math.max(6.5 * L.gap, Math.min(this.pxPerSec, this.w * 0.245));
    L.low = this.low;
    L.density = this.dpr;
    return L;
  }

  /** Сетка долей движется по тем же часам и с тем же замедлением, что и ноты. */
  setTempo(bpm: number, offsetMs = 0, speed = 100) {
    this.interval = bpm > 0 && speed > 0 ? 6000 / (bpm * speed) : 0;
    this.beatZero = speed > 0 ? (offsetMs / 1000) * (100 / speed) : 0;
  }

  reset(events: ChartEvent[]) {
    this.events = events;
    this.repeat = events.map((_, i) => isRepeat(events, i));
    this.verdicts.clear();
    this.popups = []; this.ticks = []; this.waves = [];
    this.meanSpring = { v: 0, vel: 0 };
    this.sparks.clear(); this.glow.fill(0); this.redGlow.fill(0); this.hitFlash = 0;
  }

  /** Струны события: от верхней на экране к нижней. */
  private span(ev: ChartEvent) {
    const ys = ev.notes.map((n) => stringY(this.L, n.string));
    return { yTop: Math.min(...ys), yBot: Math.max(...ys) };
  }

  /** Решение судьи пришло. now — часы картинки, сек. */
  judge(j: ChordLaneJudgment, now: number) {
    const ev = this.events[j.index];
    if (!ev) return;
    this.verdicts.set(j.index, { j, at: now });
    const { yTop } = this.span(ev);
    const g = GRADE[j.grade];
    const chord = ev.notes.length > 1;
    let sub = '';
    if (chord && j.chord) sub = `${j.chord.found.length}/${j.chord.of} нот` + (j.hit ? '' : ` · нужно ${j.chord.need}`);
    else if (j.grade === 'wrong' && j.playedMidi != null) sub = `${noteName(j.playedMidi)} вместо ${noteName(ev.notes[0].midi)}`;
    if (j.hit && j.deltaMs != null && j.grade !== 'perfect') sub += `${sub ? ' · ' : ''}${j.deltaMs > 0 ? '+' : '−'}${Math.abs(Math.round(j.deltaMs))} мс`;
    const text = !chord && j.grade === 'wrong' ? 'НЕ ТА НОТА' : g.text;
    // В быстром бое старая надпись сразу уступает место новой.
    this.popups.length = 0;
    if (this.showPopups) this.popups.push({ text, sub, color: g.color, x: Math.max(this.L.gap, this.L.hitX * 0.38), y: this.look.popupTop ? this.L.top - this.L.gap * 2.4 : yTop - this.L.gap * 0.55, born: now });

    // волна по струнам в сторону удара: вниз — от 6-й к 1-й (по экрану снизу вверх при обычном порядке)
    const found = new Set(j.chord?.found ?? (j.hit ? ev.notes.map((n) => n.midi) : []));
    const order = [...ev.notes].sort((a, b) => (ev.dir === 'up' ? a.string - b.string : b.string - a.string));
    order.forEach((n, k) => {
      const hitNote = j.hit && found.has(n.midi);
      this.waves.push({ s: n.string, at: now + k * 0.022, hit: hitNote });
    });
    if (this.waves.length > 60) this.waves.splice(0, this.waves.length - 60);
    if (j.hit) this.hitFlash = 1;
    if (j.deltaMs != null) { this.ticks.push({ ms: j.deltaMs, born: now, hit: j.hit }); if (this.ticks.length > 40) this.ticks.shift(); }
  }

  /** Средний сдвиг попаданий — стрелка на шкале «рано / поздно». */
  private meanTick(now: number) {
    const recent = this.ticks.filter((t) => t.hit && now - t.born < 8);
    if (!recent.length) return null;
    return recent.reduce((a, t) => a + t.ms, 0) / recent.length;
  }

  draw(songT: number, now: number, dt: number) {
    if (this.low !== (this.look.backing >= 1)) this.resize();
    const { ctx, w, h } = this;
    const L = (this.L = this.layout());
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    // Гриф и струны нарисованы заранее. Движущиеся лады, вспышки струн и ноты обновляются на каждом кадре.
    const top = this.bandTop(L);
    this.still(L);
    ctx.drawImage(this.wood!, 0, top, this.wood!.width / this.dpr, this.wood!.height / this.dpr);
    const beat = this.interval ? (songT - this.beatZero) / this.interval : 0;
    drawFrets(ctx, L, beat, this.interval);

    // волны: струна вспыхивает в свой момент (золото — нота найдена, красный — нет)
    for (const wv of this.waves) {
      if (!wv.done && now >= wv.at) {
        wv.done = true;
        const y = stringY(L, wv.s);
        if (wv.hit) { this.glow[wv.s - 1] = 1; this.sparks.emit(L.hitX, y, this.low ? 7 : 16, 34, clamp(L.gap / 48, 0.5, 1.1)); }
        else this.redGlow[wv.s - 1] = Math.max(this.redGlow[wv.s - 1], 0.7);
      }
    }
    this.waves = this.waves.filter((wv) => now - wv.at < 0.3);
    for (let i = 0; i < 6; i++) { this.glow[i] = Math.max(0, this.glow[i] - dt * 3); this.redGlow[i] = Math.max(0, this.redGlow[i] - dt * 2.5); }
    this.hitFlash = Math.max(0, this.hitFlash - dt * 4);
    ctx.drawImage(this.wires!, 0, top, this.wires!.width / this.dpr, this.wires!.height / this.dpr);
    drawStringGlow(ctx, L, this.glow);
    ctx.save();
    for (let s = 1; s <= 6; s++) {
      const k = this.redGlow[s - 1];
      if (k <= 0) continue;
      const y = stringY(L, s);
      ctx.beginPath(); ctx.moveTo(L.x0, y); ctx.lineTo(L.hitX + 220 * k, y);
      if (!this.low) {
        // ореол — широкая прозрачная линия: фильтр размытия на каждом кадре слишком дорог
        const halo = 16 * k / this.dpr;
        ctx.strokeStyle = `rgba(255,74,94,${0.16 * k})`; ctx.lineWidth = 2 + 2 * k + halo * 1.6; ctx.stroke();
        ctx.strokeStyle = `rgba(255,74,94,${0.28 * k})`; ctx.lineWidth = 2 + 2 * k + halo * 0.7; ctx.stroke();
      }
      ctx.strokeStyle = `rgba(255,74,94,${0.8 * k})`;
      ctx.lineWidth = 2 + 2 * k;
      ctx.stroke();
    }
    ctx.restore();

    // окно попадания
    const winPx = (this.windowMs / 1000) * L.pxPerSec;
    const y0 = L.top - L.gap * 0.55, y1 = L.top + L.gap * 5.55;
    const wg = ctx.createLinearGradient(L.hitX - winPx, 0, L.hitX + winPx, 0);
    wg.addColorStop(0, 'rgba(255,200,80,0)'); wg.addColorStop(0.5, 'rgba(255,200,80,0.10)'); wg.addColorStop(1, 'rgba(255,200,80,0)');
    ctx.fillStyle = wg;
    ctx.fillRect(L.hitX - winPx, Math.min(y0, y1), winPx * 2, Math.abs(y1 - y0));
    const pulse = this.interval ? 0.3 * Math.exp(-8 * (beat - Math.floor(beat))) : 0;
    drawHitLine(ctx, L, h, Math.max(this.hitFlash, pulse), now);

    this.drawCue(songT);
    this.sparks.update(dt);
    this.sparks.draw(ctx);
    ctx.save();
    ctx.beginPath(); ctx.rect(L.x0, 0, w - L.x0, h); ctx.clip();
    // Новая нота должна закрывать шлейф предыдущей, даже в быстрых пассажах.
    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      const x = L.hitX + (ev.t - songT) * L.pxPerSec;
      if (x > w + 160) break;
      const tailEnd = L.hitX + (ev.t + ev.dur - songT) * L.pxPerSec;
      if (tailEnd < -80 && x < -80) continue;
      if (ev.notes.length < 2) this.drawSingle(ev, i, x, tailEnd, songT, now);
      else if (this.repeat[i]) this.drawStrum(ev, i, x, songT, now);
      else this.drawChord(ev, i, x, tailEnd, songT, now);
    }

    ctx.restore();
    this.drawPopups(now);
    if (this.showMeter) this.drawMeter(now, dt);
  }

  /** Мягкая подсветка следующей струны связывает цвет метки с подписью слева. */
  private drawCue(songT: number) {
    const ev = this.events.find((e, i) => e.t >= songT && !this.verdicts.has(i));
    if (!ev) return;
    const progress = 1 - (ev.t - songT) / Math.min(0.7, this.interval || 0.5);
    if (progress <= 0) return;
    const { ctx, L } = this;
    const width = L.hitX + (ev.t - songT) * L.pxPerSec;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const n of ev.notes) {
      const y = stringY(L, n.string);
      ctx.fillStyle = stringColor(n.string);
      ctx.globalAlpha = progress * 0.12;
      badge(ctx, L.x0 / 2 - L.gap * 0.48, y - L.gap * 0.36, L.gap * 0.96, L.gap * 0.72, L.gap * 0.26);
      ctx.fill();
      ctx.globalAlpha = progress * 0.88;
      ctx.strokeStyle = stringColor(n.string); ctx.lineWidth = 1.5; ctx.stroke();
      ctx.globalAlpha = progress * 0.62;
      ctx.fillRect(L.x0, y - 1, width - L.x0, 2);
    }
    ctx.restore();
  }

  private visibility(x: number) {
    const { L } = this;
    return clamp((L.x1 + L.gap - x) / (L.gap * 2), 0, 1)
      * clamp((x - L.x0 - L.gap * 0.3) / (L.gap * 1.2), 0, 1);
  }

  private drawSingle(ev: ChartEvent, i: number, x: number, end: number, songT: number, now: number) {
    const { ctx, L } = this;
    const n = ev.notes[0], y = stringY(L, n.string), v = this.verdicts.get(i);
    const sustain = ev.dur >= 1;
    if (v?.j.hit) {
      const next = this.events[i + 1];
      const duration = next ? clamp((next.t - ev.t) * 0.58, 0.105, 0.29) : 0.29;
      const k = clamp((now - v.at) / duration, 0, 1);
      const hold = sustain ? clamp((end - L.hitX) / L.gap, 0, 1) : 0;
      if (k < 1 || hold > 0) {
        drawNotePill(ctx, L, L.hitX, y, n.fret, 'gold', {
          scale: 1 + 0.4 * (1 - k), alpha: Math.max(hold, 1 - k * k),
          flash: 1.4 * (1 - k), tailTo: hold ? end : undefined, sprite: true,
        });
      }
      return;
    }
    const alpha = this.visibility(x);
    if (v) {
      const age = now - v.at;
      drawNotePill(ctx, L, x, y + age * L.gap, n.fret, 'miss', { alpha: alpha * clamp(1 - age / 0.6, 0, 1), sprite: true });
      return;
    }
    const near = Math.abs(ev.t - songT) * 1000 < this.windowMs;
    drawNotePill(ctx, L, x, y, n.fret, near ? 'gold' : 'violet', {
      string: n.string, tailTo: sustain ? end - L.pill * 0.8 : undefined,
      alpha, trail: this.look.trails, scale: near ? 1.06 : 1, flash: near ? 0.7 : 0, sprite: true,
    });
  }

  /** Смена аккорда. Общая рамка соединяет лады, удар подсвечивает струны по очереди. */
  private drawChord(ev: ChartEvent, i: number, x: number, end: number, songT: number, now: number) {
    const { ctx, L } = this;
    const { yTop, yBot } = this.span(ev);
    const v = this.verdicts.get(i);
    const age = v ? now - v.at : 0;
    const hit = v?.j.hit;
    const hold = ev.dur >= 1;
    const near = !v && Math.abs(ev.t - songT) * 1000 < this.windowMs;
    const tail = hold && hit ? clamp((end - L.hitX) / L.gap, 0, 1) : 0;
    const alpha = hit ? Math.max(tail, clamp(1 - age / 0.42, 0, 1)) : this.visibility(x);
    if (alpha <= 0) return;
    const shake = v && !hit ? Math.sin(age * 60) * L.gap * 0.15 * clamp(1 - age / 0.35, 0, 1) : 0;
    const cx = hit ? L.hitX : x + shake;
    const frame = hit || near ? '#ffcb40' : v ? '#ff716a' : '#fff5d9';
    const width = L.pill * 1.96, pad = L.pill * 0.69;
    const y = yTop - pad, height = yBot - yTop + 2 * pad;
    const found = (midi: number) => !v?.j.chord || v.j.chord.found.includes(midi);

    ctx.save();
    ctx.globalAlpha = alpha;
    if (hold && end > cx && (!v || hit)) {
      ctx.fillStyle = frame + '16';
      ctx.fillRect(cx, y, end - cx, height);
      for (const n of ev.notes) {
        const sy = stringY(L, n.string);
        ctx.fillStyle = hit ? (found(n.midi) ? '#ffbb47' : '#75696b') : stringColor(n.string);
        ctx.fillRect(cx, sy - L.gap * 0.05, end - cx, L.gap * 0.1);
      }
    }
    badge(ctx, cx - width / 2, y, width, height, L.pill * 0.42);
    ctx.fillStyle = hit || near ? '#623911dc' : '#12142bef';
    ctx.strokeStyle = frame;
    ctx.lineWidth = Math.max(1, L.gap * (near ? 0.061 : 0.034));
    ctx.fill(); ctx.stroke();

    if (ev.name) {
      const labelH = L.gap * 0.7;
      badge(ctx, cx - width / 2, y - labelH, width, labelH + L.pill * 0.24, [labelH * 0.48, labelH * 0.48, 0, 0]);
      const enamel = ctx.createLinearGradient(0, y - labelH, 0, y + L.pill * 0.24);
      enamel.addColorStop(0, '#fffef3'); enamel.addColorStop(0.35, frame);
      enamel.addColorStop(1, hit || near ? '#e69215' : v ? '#d34042' : '#f0d49a');
      ctx.fillStyle = enamel; ctx.fill();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '800 ' + Math.round(L.gap * 0.52) + 'px Rubik, Inter, sans-serif';
      ctx.fillStyle = '#19132e';
      ctx.fillText(ev.name, cx, y - labelH * 0.45, width * 0.88);
    }
    ctx.restore();

    const order = [...ev.notes].sort((a, b) => ev.dir === 'up' ? a.string - b.string : b.string - a.string);
    order.forEach((n, j) => {
      const sy = stringY(L, n.string);
      const progress = hit ? clamp((age - j * 0.022) / 0.3, 0, 1) : 0;
      const flash = hit ? 1 - progress : near ? 0.46 : 0;
      const kind = v && (!hit || !found(n.midi)) ? 'miss' : hit || near ? 'gold' : 'violet';
      drawNotePill(ctx, L, cx, sy, n.fret, kind, {
        string: n.string, alpha: hit ? Math.max(tail, 1 - progress * progress) : alpha, flash, scale: 1 + flash * 0.22, sprite: true,
      });
      if (!hit || !found(n.midi) || progress <= 0 || progress >= 1) return;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(255,203,59,' + (1 - progress) * 0.62 + ')';
      ctx.lineWidth = 2.5 * (1 - progress) + 0.5;
      ctx.beginPath(); ctx.arc(cx, sy, L.pill * (0.6 + 1.3 * easeOutCubic(progress)), 0, Math.PI * 2);
      ctx.stroke(); ctx.restore();
    });
  }

  /** У повторного удара стрелка подсказывает движение руки, направление не влияет на оценку. */
  private drawStrum(ev: ChartEvent, i: number, x: number, songT: number, now: number) {
    const { ctx, L } = this;
    const v = this.verdicts.get(i);
    const { yTop, yBot } = this.span(ev);
    const near = !v && Math.abs(ev.t - songT) * 1000 < this.windowMs;
    const hit = v?.j.hit;
    const alpha = hit ? clamp(1 - (now - v.at) / 0.3, 0, 1) : this.visibility(x);
    if (!alpha) return;
    const cx = hit ? L.hitX : x;
    const color = hit || near ? '#ffd24f' : v ? '#ff5f4b' : '#fff4de';
    const width = L.pill * (hit ? 0.7 : 0.48);
    const top = yTop - L.pill * 0.44, bottom = yBot + L.pill * 0.44;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.4, L.gap * 0.047);
    ctx.fillStyle = '#111432';
    badge(ctx, cx - width / 2, top, width, bottom - top, width * 0.5);
    ctx.fill(); ctx.stroke();
    for (const n of ev.notes) {
      ctx.fillStyle = near || v ? color : stringColor(n.string);
      ctx.beginPath(); ctx.arc(cx, stringY(L, n.string), width * 0.31, 0, Math.PI * 2); ctx.fill();
    }

    const dir = ev.dir === 'up' ? -1 : 1;
    ctx.translate(cx, dir > 0 ? bottom : top);
    ctx.scale(1, dir);
    const r = L.gap * 0.29;
    ctx.beginPath();
    ctx.moveTo(-r, 0); ctx.lineTo(0, r * 0.66); ctx.lineTo(r, 0);
    ctx.lineTo(r, r * 0.86); ctx.lineTo(0, r * 1.56); ctx.lineTo(-r, r * 0.86);
    ctx.closePath(); ctx.fillStyle = color; ctx.fill(); ctx.restore();
  }

  /** Плашка оценки не меняется, пока летит: рисуем её со свечением один раз, дальше двигаем картинку. */
  private popupImage(p: Popup, g: number) {
    const headline = 'italic 800 ' + Math.round(g * 0.75) + 'px Rubik, Inter, sans-serif';
    const sub = '700 ' + Math.max(11, Math.round(g * 0.31)) + 'px Inter, sans-serif';
    const measure = this.ctx;
    measure.save();
    measure.font = headline;
    const textW = measure.measureText(p.text).width;
    measure.font = sub;
    const width = Math.min(Math.max(168, this.w * 0.33), Math.max(textW, measure.measureText(p.sub).width));
    measure.restore();
    const height = p.sub ? 1.38 * g : g;
    const pad = Math.ceil(g * 0.26 * 1.5 / this.dpr + 4);
    const image = document.createElement('canvas');
    image.width = Math.ceil((width + g * 0.64 + 2 * pad) * this.dpr);
    image.height = Math.ceil((height + 2 * pad) * this.dpr);
    const ctx = image.getContext('2d')!;
    ctx.scale(this.dpr, this.dpr);
    ctx.translate(pad + g * 0.32, pad + g * 0.5);
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    badge(ctx, -g * 0.32, -g * 0.5, width + g * 0.64, height, g * 0.31);
    const dark = ctx.createLinearGradient(0, -g * 0.5, 0, height - g * 0.5);
    dark.addColorStop(0, '#252850ec'); dark.addColorStop(1, '#08091feb');
    ctx.fillStyle = dark; ctx.fill();
    ctx.strokeStyle = p.color + '90'; ctx.lineWidth = 1.25; ctx.stroke();
    ctx.shadowColor = p.color + '70'; ctx.shadowBlur = g * 0.26;
    const foil = ctx.createLinearGradient(0, -g * 0.32, 0, g * 0.26);
    foil.addColorStop(0, '#fff8df'); foil.addColorStop(0.63, p.color); foil.addColorStop(1, p.color);
    ctx.fillStyle = foil;
    ctx.font = headline; ctx.fillText(p.text, 0, 0, width);
    ctx.shadowBlur = 0;
    if (p.sub) {
      ctx.font = sub; ctx.fillStyle = '#fff5de';
      ctx.textAlign = 'center'; ctx.fillText(p.sub, width * 0.5, g * 0.58, width);
    }
    p.image = image; p.pad = pad;
  }

  private drawPopups(now: number) {
    const { ctx, L } = this;
    for (const p of this.popups) {
      const k = clamp((now - p.born) / 0.74, 0, 1);
      if (k >= 1) continue;
      const g = clamp(L.gap, 22, 52);
      if (!p.image) this.popupImage(p, g);
      const image = p.image!, pad = p.pad!;
      ctx.save();
      const s = k < 0.15 ? 0.65 + 0.35 * easeOutBack(k / 0.15) : 1;
      ctx.translate(p.x, p.y - g * 0.58 * easeOutCubic(k));
      ctx.scale(s, s);
      ctx.globalAlpha = 1 - k ** 3;
      ctx.rotate(-0.032);
      ctx.drawImage(image, -g * 0.32 - pad, -g * 0.5 - pad, image.width / this.dpr, image.height / this.dpr);
      ctx.restore();
    }
    this.popups = this.popups.filter(p => now - p.born < 0.74);
  }

  /** На шкалу попадают последние удары и их среднее отклонение от линии. */
  private drawMeter(now: number, dt: number) {
    const { ctx, L } = this;
    const half = clamp(this.w * 0.105, 76, 168);
    const cx = Math.max(half + 14, L.hitX);
    const cy = this.look.meterBottom ? this.h - L.gap * 0.51 : L.top - L.gap * 2.4;
    const range = Math.max(this.windowMs, 100);
    const xOf = (ms: number) => cx + clamp(ms / range, -1, 1) * half;
    const compact = L.gap < 32;
    const h = Math.round(clamp(L.gap * 0.16, 4, 9));
    ctx.save();
    const zone = (ms: number, c: string) => {
      ctx.fillStyle = c; badge(ctx, xOf(-ms), cy - h / 2, xOf(ms) - xOf(-ms), h, h * 0.5); ctx.fill();
    };
    zone(range, '#a54a57'); zone(Math.min(range, 100), '#32677e'); zone(35, '#dda241');
    ctx.fillStyle = '#fff5dc'; ctx.fillRect(cx - 1, cy - h / 2 - 2, 2, h + 4);
    ctx.font = '700 ' + clamp(Math.round(Math.min(L.gap * 0.24, half * 0.114)), 10, 14) + 'px Inter, sans-serif';
    ctx.fillStyle = '#c6bdb4';
    if (!compact) {
      ctx.textAlign = 'left'; ctx.fillText('РАНО', cx - half, cy - h - 2);
      ctx.textAlign = 'right'; ctx.fillText('ПОЗДНО', cx + half, cy - h - 2);
    }
    for (const t of this.ticks) {
      const age = now - t.born;
      if (age > 6) continue;
      const a = clamp(1 - age / 6, 0, 1);
      ctx.fillStyle = t.hit ? `rgba(255,236,170,${a})` : `rgba(255,90,80,${a})`;
      ctx.fillRect(xOf(t.ms) - 1, cy - h, 2, h * 2);
    }
    const m = this.meanTick(now);
    if (m != null) {
      const f = -220 * (this.meanSpring.v - m) - 22 * this.meanSpring.vel;
      this.meanSpring.vel += f * dt; this.meanSpring.v += this.meanSpring.vel * dt;
      const x = xOf(this.meanSpring.v);
      ctx.fillStyle = '#80ffda';
      ctx.beginPath(); ctx.moveTo(x, cy + h * 0.5); ctx.lineTo(x - h, cy + h * 1.8); ctx.lineTo(x + h, cy + h * 1.8); ctx.closePath(); ctx.fill();
      if (!compact) {
        ctx.textAlign = 'center'; ctx.fillStyle = '#fff4dd';
        const mv = Math.round(this.meanSpring.v);
        ctx.fillText(`${mv > 0 ? '+' : mv < 0 ? '−' : '±'}${Math.abs(mv)} мс`, cx, cy - h - 2);
      }
    }
    ctx.restore();
  }

  dispose() {
    document.fonts?.removeEventListener?.('loadingdone', this.reface);
    this.forget(); this.canvas.remove();
  }
}
