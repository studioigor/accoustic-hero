// Процессор захвата звука (AudioWorklet): работает в аудио-потоке и пересылает сэмплы входа в главный поток.
// Файл грузится отдельным модулем (см. capture.ts), поэтому здесь нет импортов и нет DOM.
//
// Сообщение в главный поток: { samples: Float32Array, frame: number }
//   samples — кусок входа (первый канал), по умолчанию 512 отсчётов (4 блока по 128);
//   frame   — номер первого отсчёта куска по часам AudioContext (currentFrame): время = frame / sampleRate.

// Глобалы AudioWorkletGlobalScope (в lib.dom их нет).
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: { processorOptions?: unknown });
}
declare function registerProcessor(name: string, ctor: new (options?: { processorOptions?: unknown }) => AudioWorkletProcessor): void;

export interface CaptureMessage { samples: Float32Array; frame: number }

class CaptureProcessor extends AudioWorkletProcessor {
  private readonly chunk: number;
  private buf: Float32Array;
  private filled = 0;
  private startFrame = 0;
  private stopped = false;

  constructor(options?: { processorOptions?: unknown }) {
    super(options);
    const o = (options?.processorOptions ?? {}) as { chunkSize?: number };
    this.chunk = Math.max(128, Math.floor(o.chunkSize ?? 512));
    this.buf = new Float32Array(this.chunk);
    this.port.onmessage = (e: MessageEvent) => { if (e.data === 'stop') this.stopped = true; };
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.stopped) return false;
    const ch = inputs[0]?.[0];
    // входа нет (источник ещё не подключён или уже отключён) — шлём тишину, чтобы время шло без дыр
    const n = ch ? ch.length : 128;
    let i = 0;
    while (i < n) {
      if (this.filled === 0) this.startFrame = currentFrame + i;
      const take = Math.min(n - i, this.chunk - this.filled);
      if (ch) this.buf.set(ch.subarray(i, i + take), this.filled);
      else this.buf.fill(0, this.filled, this.filled + take);
      this.filled += take; i += take;
      if (this.filled === this.chunk) {
        const out = this.buf;
        const msg: CaptureMessage = { samples: out, frame: this.startFrame };
        this.port.postMessage(msg, [out.buffer]); // буфер уезжает без копии, берём новый
        this.buf = new Float32Array(this.chunk);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('capture-processor', CaptureProcessor);
