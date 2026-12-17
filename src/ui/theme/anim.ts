// Микроанимации: пружина, твин, перезапуск CSS-анимации.

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
export const easeOutBack = (t: number) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };

/** Пружина: плавно догоняет цель (стрелка тюнера, уровень микрофона, счёт). */
export class Spring {
  value: number;
  velocity = 0;
  target: number;
  constructor(v = 0, public stiffness = 170, public damping = 18) { this.value = v; this.target = v; }
  step(dt: number): number {
    const f = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
    this.velocity += f * dt;
    this.value += this.velocity * dt;
    return this.value;
  }
  snap(v: number) { this.value = v; this.target = v; this.velocity = 0; }
}

/** Перезапустить CSS-класс анимации (даже если он уже стоит). */
export function replayClass(el: Element, cls: string) {
  el.classList.remove(cls);
  void (el as HTMLElement).offsetWidth;
  el.classList.add(cls);
}

type Tick = (dt: number, t: number) => void;
const ticks = new Set<Tick>();
let last = 0;
let running = false;
function loop(t: number) {
  const dt = last ? Math.min(0.05, (t - last) / 1000) : 0;
  last = t;
  ticks.forEach((f) => f(dt, t / 1000));
  if (ticks.size) requestAnimationFrame(loop); else { running = false; last = 0; }
}
/** Подписка на кадры отрисовки (только для картинки — игровое время берём из аудио-часов). */
export function onFrame(f: Tick): () => void {
  ticks.add(f);
  if (!running) { running = true; requestAnimationFrame(loop); }
  return () => ticks.delete(f);
}
