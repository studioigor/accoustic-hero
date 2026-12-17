// Уровень сигнала для индикатора микрофона и предупреждений «тихо / перегруз».

export interface Level { rms: number; peak: number; db: number; clipping: boolean }

export function measureLevel(buf: Float32Array): Level {
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    sum += v * v;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sum / Math.max(1, buf.length));
  return { rms, peak, db: 20 * Math.log10(rms + 1e-12), clipping: peak >= 0.99 };
}

/** Уровень в долях шкалы 0…1 (−60 дБ … 0 дБ). */
export const dbToMeter = (db: number) => Math.min(1, Math.max(0, (db + 60) / 60));

/** Снимает уровень с узла через AnalyserNode. */
export class LevelTap {
  readonly analyser: AnalyserNode;
  private buf: Float32Array<ArrayBuffer>;
  constructor(ctx: AudioContext, input: AudioNode) {
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.buf = new Float32Array(this.analyser.fftSize);
    input.connect(this.analyser);
  }
  read(): Level {
    this.analyser.getFloatTimeDomainData(this.buf);
    return measureLevel(this.buf);
  }
}
