// Калибровка под метроном — картинка. Кольцо пульсирует на каждый щелчок, каждый удар игрока
// падает точкой на шкалу «раньше / позже», зелёная линия среднего ползёт к итоговому смещению.
// Сама математика — src/game/calibration.ts (estimateOffset). Этот класс только показывает и собирает атаки.
import { h } from '../theme/dom';
import { replayClass } from '../theme/anim';
import { estimateOffset } from '../../game/calibration';

export interface CalibResult {
  offsetMs: number;
  spreadMs: number;
  used: number;
  total: number;
  ok: boolean;
  why?: string;
}

const RANGE = 200; // шкала ±200 мс

export class CalibView {
  readonly el: HTMLElement;
  private ring: HTMLElement;
  private count: HTMLElement;
  private big: HTMLElement;
  private status: HTMLElement;
  private axis: HTMLElement;
  private mean: HTMLElement;
  private beatsRow: HTMLElement;
  private beatDots: HTMLElement[] = [];
  private beats: number[] = [];
  private onsets: number[] = [];
  private nextBeat = 0;
  private done: ((r: CalibResult) => void) | null = null;
  private running = false;
  private countIn: number[] = [];
  private nextCount = 0;

  constructor() {
    this.count = h('div.cv-ring__count', null, '0 / 16');
    this.big = h('div.cv-ring__big', null, '— мс');
    this.ring = h('div.cv-ring', null, h('div.cv-ring__wave'), h('div.cv-ring__core', null, this.big, this.count));
    this.mean = h('div.cv-axis__mean');
    this.axis = h('div.cv-axis', null,
      h('div.cv-axis__zero'), this.mean,
      h('span.cv-axis__lbl.is-l', null, 'раньше'), h('span.cv-axis__lbl.is-c', null, '0'), h('span.cv-axis__lbl.is-r', null, 'позже'));
    this.beatsRow = h('div.cv-beats');
    this.status = h('div.cv-status', null, 'Дёргай открытую 5-ю струну (ля) на каждый щелчок — 16 раз. Щелчки — в наушники.');
    this.el = h('div.cv', null, this.ring, this.beatsRow, this.axis, this.status);
  }

  /** Начать: beats — доли метронома по часам AudioContext; countIn — щелчки отсчёта (не считаются). */
  start(beats: number[], countIn: number[] = []): Promise<CalibResult> {
    this.beats = beats;
    this.countIn = countIn;
    this.nextCount = 0;
    this.onsets = [];
    this.nextBeat = 0;
    this.running = true;
    this.axis.querySelectorAll('.cv-dot').forEach((d) => d.remove());
    this.mean.classList.remove('is-on');
    this.el.classList.remove('is-done', 'is-fail');
    this.beatsRow.replaceChildren(...(this.beatDots = beats.map(() => h('i'))));
    this.count.textContent = `0 / ${beats.length}`;
    this.big.textContent = '— мс';
    this.status.textContent = 'Дёргай открытую 5-ю струну (ля) на каждый щелчок — 16 раз. Щелчки — в наушники.';
    return new Promise((res) => { this.done = res; });
  }

  /** Атака игрока (время по часам AudioContext). */
  onset(t: number) {
    if (!this.running) return;
    this.onsets.push(t);
    // ближайшая доля — для точки на шкале
    let bi = -1, best = Infinity;
    this.beats.forEach((b, i) => { const d = Math.abs(t - b); if (d < best) { best = d; bi = i; } });
    if (bi < 0) return;
    const ms = (t - this.beats[bi]) * 1000;
    if (Math.abs(ms) > 300) return; // не к доле — лишний удар
    const dot = h('i.cv-dot');
    dot.style.left = `${50 + Math.max(-1, Math.min(1, ms / RANGE)) * 50}%`;
    dot.style.setProperty('--dy', `${(Math.random() - 0.5) * 18}px`);
    if (Math.abs(ms) > 150) dot.classList.add('is-out');
    this.axis.append(dot);
    this.beatDots[bi]?.classList.add('is-hit');
    replayClass(this.ring, 'is-hit');
    // живое значение — медиана того, что уже есть
    const live = this.onsets.length >= 3 ? estimateOffset(this.beats.slice(0, Math.max(this.nextBeat, bi + 1)), this.onsets, { minUsed: 3 }) : null;
    if (live && Number.isFinite(live.offsetMs)) this.showOffset(live.offsetMs);
  }

  private showOffset(ms: number) {
    const v = Math.round(ms);
    this.big.textContent = `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)} мс`;
    this.mean.classList.add('is-on');
    this.mean.style.left = `${50 + Math.max(-1, Math.min(1, ms / RANGE)) * 50}%`;
  }

  /** Кадр: now — часы AudioContext, outLat — задержка вывода (щелчок слышно позже, чем он поставлен). */
  tick(now: number, outLat = 0) {
    if (!this.running) return;
    const heard = now - outLat;
    while (this.nextCount < this.countIn.length && this.countIn[this.nextCount] <= heard) {
      this.nextCount++;
      replayClass(this.ring, 'is-count');
      this.count.textContent = `${this.countIn.length - this.nextCount + 1}…`;
    }
    while (this.nextBeat < this.beats.length && this.beats[this.nextBeat] <= heard) {
      this.beatDots[this.nextBeat]?.classList.add('is-past');
      this.nextBeat++;
      replayClass(this.ring, 'is-beat');
      this.count.textContent = `${this.nextBeat} / ${this.beats.length}`;
    }
    const last = this.beats[this.beats.length - 1];
    if (last != null && heard > last + 0.45) this.finish();
  }

  private finish() {
    this.running = false;
    const r = estimateOffset(this.beats, this.onsets);
    const res: CalibResult = { offsetMs: r.offsetMs, spreadMs: r.spreadMs, used: r.used, total: r.total, ok: r.ok, why: r.why };
    if (r.ok) {
      this.showOffset(r.offsetMs);
      this.el.classList.add('is-done');
      const v = Math.round(r.offsetMs);
      this.status.innerHTML = `Готово: звук приходит <b>${v >= 0 ? 'позже' : 'раньше'} на ${Math.abs(v)} мс</b> · разброс ±${Math.round(r.spreadMs)} мс · ударов в такт ${r.used} из ${r.total}`;
    } else {
      this.el.classList.add('is-fail');
      replayClass(this.el, 'is-shake');
      this.status.textContent = `Не вышло: ${r.why ?? 'удары не попали в такт'}. Попробуй ещё раз.`;
    }
    this.done?.(res);
    this.done = null;
  }

  get isRunning() { return this.running; }
  cancel() { this.running = false; this.done = null; }
}
