// Захват сэмплов из узла Web Audio в главный поток для тюнера и детекторов игры.
//
// Сэмплы снимает AudioWorklet (capture-worklet.ts) в аудио-потоке и шлёт кусками через port.
// Время каждого куска — по часам AudioContext (номер отсчёта), а не performance.now.

import type { CaptureMessage } from './capture-worklet';
// Vite собирает процессор отдельным файлом и отдаёт его адрес (работает и в dev, и в сборке).
import workletUrl from './capture-worklet.ts?worker&url';

export interface CaptureOptions {
  /** Размер куска, отсчёты (кратно 128). 512 ≈ 11 мс при 48 кГц: сообщений в 4 раза меньше, чем блоков. */
  chunkSize: number;
}

export interface CaptureChunk {
  /** Сэмплы первого канала, −1…1. Буфер ваш: можно хранить. */
  samples: Float32Array;
  /** Номер первого отсчёта куска по часам AudioContext. */
  frame: number;
  /** Время первого отсчёта, сек по часам AudioContext (= frame / sampleRate, та же шкала, что ctx.currentTime). */
  time: number;
  sampleRate: number;
}

export interface Capture {
  /** Узел-приёмник (на случай, если нужно подключить ещё один источник). null, пока worklet грузится. */
  readonly node: AudioWorkletNode | null;
  /** Готов ли захват: процессор загружен и подключён. Отклоняется, если worklet не загрузился. */
  readonly ready: Promise<void>;
  /** Отключить и остановить. Можно звать в любой момент, повторно — безопасно. */
  stop(): void;
}

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

/** Загрузить процессор в контекст (один раз на контекст). */
export function loadCaptureWorklet(ctx: BaseAudioContext): Promise<void> {
  let p = loaded.get(ctx);
  if (!p) {
    // через then: если audioWorklet недоступен (страница не по https/localhost), это отказ промиса, а не исключение
    p = Promise.resolve().then(() => ctx.audioWorklet.addModule(workletUrl));
    loaded.set(ctx, p);
    p.catch(() => loaded.delete(ctx)); // не вышло — в следующий раз попробуем снова
  }
  return p;
}

/**
 * Начать захват: каждый кусок входа source приходит в onChunk (в главном потоке, вне rAF).
 * Возвращается сразу; сам процессор подключается, когда загрузится (см. ready).
 */
export function startCapture(
  ctx: AudioContext,
  source: AudioNode,
  onChunk: (chunk: CaptureChunk) => void,
  opts: Partial<CaptureOptions> = {},
): Capture {
  const chunkSize = opts.chunkSize ?? 512;
  let node: AudioWorkletNode | null = null;
  let mute: GainNode | null = null;
  let stopped = false;

  const ready = loadCaptureWorklet(ctx).then(() => {
    if (stopped) return;
    node = new AudioWorkletNode(ctx, 'capture-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers', // стерео-вход сводится в моно
      processorOptions: { chunkSize },
    });
    node.port.onmessage = (e: MessageEvent<CaptureMessage>) => {
      if (stopped) return;
      const { samples, frame } = e.data;
      onChunk({ samples, frame, time: frame / ctx.sampleRate, sampleRate: ctx.sampleRate });
    };
    // Чтобы граф «тикал», узел должен вести к выходу. Звук при этом не нужен (иначе микрофон пойдёт
    // в наушники): процессор на выход ничего не пишет, и на всякий случай стоит усилитель с нулём.
    mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);
  });

  return {
    get node() { return node; },
    ready,
    stop() {
      if (stopped) return;
      stopped = true;
      if (node) {
        try { source.disconnect(node); } catch { /* источник уже отключён */ }
        node.port.postMessage('stop');
        node.port.onmessage = null;
        node.disconnect();
      }
      mute?.disconnect();
    },
  };
}
