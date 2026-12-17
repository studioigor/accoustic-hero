// Комплексное БПФ для проверки аккордов и оценки спектрального потока.

export class Fft {
  readonly re: Float64Array;
  readonly im: Float64Array;
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(readonly n: number) {
    const bits = Math.round(Math.log2(n));
    if (1 << bits !== n) throw new Error(`Fft: размер ${n} не степень двойки`);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); this.rev[i] = r; }
    this.cos = new Float64Array(n / 2); this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { this.cos[i] = Math.cos((2 * Math.PI * i) / n); this.sin[i] = Math.sin((2 * Math.PI * i) / n); }
    this.re = new Float64Array(n); this.im = new Float64Array(n);
  }

  /** Прямое БПФ на месте: re и im уже заполнены, результат — в них же. */
  run(): void {
    const n = this.n, re = this.re, im = this.im, rev = this.rev, cos = this.cos, sin = this.sin;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { const t = re[i]; re[i] = re[j]; re[j] = t; const u = im[i]; im[i] = im[j]; im[j] = u; } }
    for (let size = 2, half = 1, step = n >> 1; size <= n; size <<= 1, half <<= 1, step >>= 1) {
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half, wr = cos[k], wi = sin[k];
          const tr = re[l] * wr + im[l] * wi, ti = im[l] * wr - re[l] * wi;
          re[l] = re[j] - tr; im[l] = im[j] - ti; re[j] += tr; im[j] += ti;
        }
      }
    }
  }
}
