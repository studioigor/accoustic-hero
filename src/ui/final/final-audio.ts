// звук песни в наушниках — минусовка и гитарный стем, у каждого своя громкость.
// Старт — в заранее назначенный момент по часам AudioContext, с любого места песни (повтор слабого куска, музыка в меню).
export class FinalAudio {
  readonly backGain: GainNode;
  readonly guitarGain: GainNode;
  readonly out: GainNode;
  private nodes: AudioBufferSourceNode[] = [];
  guitar: AudioBufferSourceNode | null = null;
  constructor(private ctx: AudioContext) {
    this.out = ctx.createGain();
    this.out.connect(ctx.destination);
    this.backGain = ctx.createGain(); this.guitarGain = ctx.createGain();
    this.backGain.connect(this.out); this.guitarGain.connect(this.out);
  }
  prepare(backing: AudioBuffer | null, guitar: AudioBuffer | null) {
    this.stop();
    this.backGain.gain.cancelScheduledValues(0);
    this.guitarGain.gain.cancelScheduledValues(0);
    const mk = (buf: AudioBuffer, out: GainNode) => { const n = this.ctx.createBufferSource(); n.buffer = buf; n.connect(out); this.nodes.push(n); return n; };
    if (backing) mk(backing, this.backGain);
    this.guitar = guitar ? mk(guitar, this.guitarGain) : null;
  }
  /** at — момент по часам AudioContext, offset — с какой секунды файла. */
  start(at: number, offset = 0) { for (const n of this.nodes) n.start(at, Math.max(0, offset)); }
  /** При смене уровня в меню минусовка продолжает играть, меняется только гитара. */
  switchGuitar(buffer: AudioBuffer, songZero: number) {
    const old = this.guitar;
    if (!old || old.buffer === buffer) return;
    const next = this.ctx.createBufferSource();
    next.buffer = buffer;
    next.connect(this.guitarGain);
    const now = this.ctx.currentTime, at = now + 0.015;
    const gain = this.guitarGain.gain, volume = gain.value;
    gain.setValueAtTime(volume, now);
    gain.linearRampToValueAtTime(0, at);
    gain.linearRampToValueAtTime(volume, at + 0.015);
    old.stop(at);
    next.start(at, Math.max(0, at - songZero));
    this.nodes[this.nodes.indexOf(old)] = next;
    this.guitar = next;
  }
  stop() {
    for (const n of this.nodes) { try { n.stop(); } catch { /* ещё не стартовал */ } n.disconnect(); }
    this.nodes = []; this.guitar = null;
  }
  /** Плавно убрать звук и остановить (выход в меню, смена песни в меню). */
  fadeOut(sec = 0.3) {
    const t = this.ctx.currentTime, nodes = this.nodes, g = this.out.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + sec);
    this.nodes = []; this.guitar = null;
    setTimeout(() => {
      for (const n of nodes) { try { n.stop(); } catch { /* уже */ } n.disconnect(); }
    }, sec * 1000 + 40);
  }
  /** Вернуть общий уровень (после fadeOut) — плавно, за fade секунд. */
  fadeIn(at: number, fade = 0) {
    const g = this.out.gain;
    g.cancelScheduledValues(0);
    if (fade > 0) { g.setValueAtTime(0, at); g.linearRampToValueAtTime(1, at + fade); } else g.setValueAtTime(1, at);
  }
  dispose() { this.stop(); this.backGain.disconnect(); this.guitarGain.disconnect(); this.out.disconnect(); }
}
