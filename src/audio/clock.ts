// Единые часы игры — время аудио, а не кадры отрисовки.

export class AudioClock {
  constructor(readonly ctx: AudioContext) {}
  /** Секунды по аудио-часам. */
  now(): number { return this.ctx.currentTime; }
  /** Оценка задержки вывода звука (сек) — в наушники. */
  outputLatency(): number {
    const c = this.ctx as AudioContext & { outputLatency?: number };
    return (c.outputLatency ?? 0) + (c.baseLatency ?? 0);
  }
}

let shared: AudioContext | null = null;
/** Один AudioContext на всю игру (создаётся по первому клику — так требует браузер). */
export function audioContext(): AudioContext {
  if (!shared) shared = new AudioContext({ latencyHint: 'interactive' });
  return shared;
}

/**
 * Плавные часы для картинки. Время AudioContext растёт ступеньками в размер аудиоблока (3–10 мс),
 * метки времени кадров тоже гуляют на миллисекунду-другую, а сами кадры выходят на экран ровно.
 * Если двигать ленту нот прямо по часам звука, она едет рывками: за один кадр проходит чуть больше
 * положенного, за следующий — чуть меньше. Здесь время идёт ровными шагами экрана и плавно,
 * за полсекунды, подтягивается к часам звука. Судья этими часами не пользуется: попадания считаются
 * по точному времени звука.
 */
export class SmoothClock {
  private time = 0;
  private locked = false;
  /** шаг экрана, сек; 0 — ещё не знаем */
  private refresh = 0;
  private first: number[] = [];
  private spans = new Float64Array(240);
  private counts = new Uint8Array(240);
  private slot = 0;
  private span = 0;
  private count = 0;
  private odd = 0;

  /** audio — время по часам звука, dt — время с прошлого кадра; всё в секундах. */
  at(audio: number, dt: number): number {
    // Пауза, смена устройства вывода, перемотка: расхождение больше 50 мс не догоняем, а принимаем сразу.
    if (!this.locked || !(dt > 0) || Math.abs(audio - this.time - dt) > 0.05) {
      this.time = audio; this.locked = true;
      return this.time;
    }
    this.time += this.even(dt);
    this.time += (audio - this.time) * (1 - Math.exp(-dt / 0.5));
    return this.time;
  }

  /**
   * Кадр занял целое число шагов экрана: 8,1 и 8,6 мс на экране 120 Гц — это один и тот же шаг 8,33 мс.
   * Сам шаг — время последних 240 кадров, делённое на число шагов в них: разброс меток в сумме гасится.
   */
  private even(dt: number): number {
    if (!this.refresh) {
      this.first.push(dt);
      if (this.first.length < 20) return dt;
      this.refresh = this.first.sort((a, b) => a - b)[10];
      this.first = [];
    }
    const steps = Math.round(dt / this.refresh);
    if (steps < 1 || steps > 4 || Math.abs(dt - steps * this.refresh) > this.refresh * 0.45) {
      // кадры идут не в ритме экрана (другой экран, браузер без синхронизации) — шаг измеряем заново
      if (++this.odd > 30) { this.refresh = 0; this.span = this.count = this.odd = 0; this.spans.fill(0); this.counts.fill(0); }
      return dt;
    }
    this.odd = 0;
    this.span += dt - this.spans[this.slot];
    this.count += steps - this.counts[this.slot];
    this.spans[this.slot] = dt;
    this.counts[this.slot] = steps;
    this.slot = (this.slot + 1) % this.spans.length;
    if (this.count >= 30) this.refresh = this.span / this.count;
    return steps * this.refresh;
  }
}
