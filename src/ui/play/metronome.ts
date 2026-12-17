// Щелчки метронома по аудио-часам: каждый щелчок заранее ставится на точное время ctx.
// Звук — в наушники: микрофон не должен слышать щелчки.
export class Metronome {
  private nodes: AudioScheduledSourceNode[] = [];
  private out: GainNode;
  constructor(private ctx: AudioContext, volume = 0.35) {
    this.out = ctx.createGain();
    this.out.gain.value = volume;
    this.out.connect(ctx.destination);
  }
  /** Щелчок в момент t (часы ctx); accent — первая доля, выше и громче. */
  click(t: number, accent = false) {
    const { ctx } = this;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'square';
    o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(accent ? 0.9 : 0.6, t + 0.001);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.06);
    this.nodes.push(o);
    o.onended = () => { this.nodes = this.nodes.filter((n) => n !== o); g.disconnect(); };
  }
  schedule(times: number[], accentEvery = 4) {
    times.forEach((t, i) => this.click(t, i % accentEvery === 0));
  }
  set volume(v: number) { this.out.gain.value = v; }
  stop() {
    for (const n of this.nodes) { try { n.stop(); } catch { /* уже */ } }
    this.nodes = [];
  }
  dispose() { this.stop(); this.out.disconnect(); }
}
