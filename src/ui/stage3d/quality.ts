// Автоупрощение: меряем кадры скользящим окном и шагаем по качеству high → medium → low и обратно.
// Вниз — быстро (средний кадр за 2 с дольше 22 мс или четыре кадра подряд дольше четверти секунды),
// вверх — осторожно (6 с подряд быстрее 13 мс),
// и после каждого возврата вниз ждём всё дольше: картинка не должна мигать туда-сюда.
// Во время песни качество стараемся не трогать: смена пересобирает шейдеры и буферы, а это подвисание на десятую секунды.
// Вместо этого сцена рисуется реже — вдвое, потом вчетверо (лента нот идёт с прежней частотой), а шаг вниз
// откладывается до конца песни. Только если и вчетверо реже мало, качество снижается прямо в песне.
// Разгрузка обратима: если просадку вызвала чужая нагрузка (запись экрана, монтаж видео в соседней программе)
// и она закончилась, сцена возвращается к полной частоте, и качество после песни остаётся прежним.
import type { StageQuality } from './stage3d';

const ORDER: StageQuality[] = ['low', 'medium', 'high'];
const WINDOW = 2.0;          // секунды
const SLOW_MS = 22;
const FAST_MS = 13;
const FAST_HOLD = 6;         // секунды
const LONG_RUN = 4;          // столько кадров дольше четверти секунды подряд — это уже не случайная заминка
const MAX_STRIDE = 4;        // во время песни сцену можно рисовать вдвое и вчетверо реже
const EASY_MS = 18;          // кадры идут вовремя: разгрузку можно пробовать снять
const EASY_HOLD = 4;         // секунды

export class QualityGovernor {
  auto = true;
  /** Не поднимать качество прямо сейчас: идёт песня, а смена качества — это рывок (пересборка шейдеров). Вниз — можно всегда. */
  holdUp = false;
  /**
   * Идёт песня: вместо шага вниз просим рисовать сцену реже (onStride) и запоминаем долг.
   * Долг возвращает settle() — когда песня закончилась и рывок никто не заметит.
   */
  deferDown = false;
  /** Во сколько раз реже рисовать сцену: 1, 2 или 4. */
  onStride?: (stride: number) => void;
  stride = 1;
  quality: StageQuality;
  /** средний кадр за окно, мс */
  frameMs = 16.7;
  fps = 60;
  private times: number[] = [];
  private stamps: number[] = [];
  private sum = 0;
  private fastFor = 0;
  private settleUntil = 0;
  private upBlockedUntil = 0;
  private bounces = 0;
  private lastUpAt = -1e9;
  private longRun = 0;
  private now = 0;
  private owed = 0;
  private easyFor = 0;
  private easyHold = EASY_HOLD;
  private restoredAt = -1e9;
  private relapses = 0;

  constructor(start: StageQuality, private apply: (q: StageQuality, fps: number) => void) { this.quality = start; }

  /**
   * dt — время кадра в секундах (по часам экрана, не по часам песни). Если сцена рисуется не на каждом кадре
   * экрана, сюда приходит время, приведённое к одному кадру, а elapsed — сколько прошло на самом деле.
   */
  frame(dt: number, elapsed = dt) {
    if (dt > 0.25) {
      // Одиночный долгий кадр — вкладка была в фоне или страница подвисла на загрузке: это не скорость видеокарты.
      // Но несколько таких подряд — уже она: без видеокарты кадр рисуется по полсекунды, и ждать полного окна незачем
      this.reset();
      this.now += Math.min(elapsed, 1);
      if (++this.longRun >= LONG_RUN) {
        this.longRun = 0;
        this.frameMs = dt * 1000; this.fps = 1 / dt;
        const at = ORDER.indexOf(this.quality);
        if (this.auto && this.relieve()) return;
        if (this.auto && at > 0) { this.upBlockedUntil = this.now + 60; this.set(ORDER[at - 1]); }
      }
      return;
    }
    this.longRun = 0;
    this.now += elapsed;
    this.times.push(dt); this.stamps.push(this.now); this.sum += dt;
    while (this.stamps.length && this.now - this.stamps[0] > WINDOW) { this.sum -= this.times.shift()!; this.stamps.shift(); }
    if (!this.times.length) return;
    this.frameMs = (this.sum / this.times.length) * 1000;
    this.fps = 1000 / this.frameMs;
    if (!this.auto || this.now < this.settleUntil) return;
    const full = this.now - this.stamps[0] > WINDOW * 0.9;
    const idx = ORDER.indexOf(this.quality);
    if (full && this.frameMs > SLOW_MS && this.relieve()) return;
    if (this.stride > 1) {
      if (this.frameMs < EASY_MS) this.easyFor += elapsed; else this.easyFor = 0;
      if (full && this.easyFor >= this.easyHold) { this.restore(); return; }
    } else if (this.relapses && this.now - this.restoredAt > 20) {
      // полная частота держится уже двадцать секунд — прошлые неудачи были из-за чужой нагрузки
      this.relapses = 0; this.easyHold = EASY_HOLD;
    }
    if (full && this.frameMs > SLOW_MS && idx > 0) {
      // если только что поднимались и сразу просели — запоминаем и дольше не пробуем
      if (this.now - this.lastUpAt < 20) this.bounces++;
      this.upBlockedUntil = this.now + 12 + 30 * this.bounces;
      this.set(ORDER[idx - 1]);
      return;
    }
    if (this.frameMs < FAST_MS) this.fastFor += elapsed; else this.fastFor = 0;
    if (this.fastFor >= FAST_HOLD && !this.holdUp && idx < ORDER.length - 1 && this.now > this.upBlockedUntil && this.bounces < 3) {
      this.lastUpAt = this.now;
      this.set(ORDER[idx + 1]);
    }
  }

  /** Зафиксировать качество вручную или вернуть автоматику. */
  force(q: StageQuality | 'auto') {
    this.owed = 0; this.relapses = 0;
    if (q === 'auto') { this.auto = true; this.bounces = 0; this.upBlockedUntil = 0; this.reset(); return; }
    this.auto = false;
    if (q !== this.quality) this.set(q);
  }

  /** Песня закончилась: вернуть сцене полную частоту и сделать отложенные шаги вниз. */
  settle() {
    this.easyFor = 0; this.easyHold = EASY_HOLD;
    if (this.stride !== 1) { this.stride = 1; this.onStride?.(1); }
    const idx = ORDER.indexOf(this.quality);
    // полную частоту пробовали вернуть и не удержали — значит, дело в самой машине: хотя бы один шаг вниз
    const to = Math.max(0, idx - Math.max(this.owed, this.relapses ? 1 : 0));
    this.owed = 0; this.relapses = 0;
    if (!this.auto || to === idx) { this.reset(); return; }
    this.upBlockedUntil = this.now + 12 + 30 * this.bounces;
    this.set(ORDER[to]);
  }

  /** Дешёвая разгрузка посреди песни. false — разгружать больше нечем, остаётся обычный шаг вниз. */
  private relieve(): boolean {
    if (!this.deferDown || this.stride >= MAX_STRIDE) return false;
    // только что вернули частоту и снова не успеваем — в следующий раз ждём дольше, чтобы картинку не качало
    if (this.now - this.restoredAt < 15) { this.easyHold = Math.min(60, this.easyHold * 3); this.relapses++; }
    this.stride *= 2;
    this.owed = Math.min(this.owed + 1, ORDER.indexOf(this.quality));
    this.reset();
    this.settleUntil = this.now + 1;
    this.onStride?.(this.stride);
    return true;
  }

  /** Кадры снова идут вовремя: возвращаем сцене одну ступень частоты и списываем одну ступень долга. */
  private restore() {
    this.stride /= 2;
    this.owed = Math.max(0, this.owed - 1);
    this.restoredAt = this.now;
    this.reset();
    this.settleUntil = this.now + 1;
    this.onStride?.(this.stride);
  }

  private set(q: StageQuality) {
    this.quality = q;
    this.owed = 0; this.relapses = 0;
    this.reset();
    this.settleUntil = this.now + 2.5;   // смена качества сама даёт рывок (шейдеры пересобираются) — не считаем его
    this.apply(q, this.fps);
  }

  private reset() { this.times = []; this.stamps = []; this.sum = 0; this.fastFor = 0; this.easyFor = 0; }
}
