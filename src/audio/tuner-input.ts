// Тюнер в браузере: узел Web Audio (микрофон или запись) → сэмплы → PitchTracker → показания.
// Детектор крутится в главном потоке прямо в обработчике сообщений от worklet (не в rAF): показание
// готово через ~1 мс после того, как пришёл кусок звука, и не зависит от частоты кадров.

import { startCapture } from './capture';
import { PitchTracker, type TrackerOptions, type TunerReading } from './pitch';

export interface PitchInput {
  /** Трекер: read() — последнее показание, debug — что он «видел» в последнем кадре. */
  readonly tracker: PitchTracker;
  /** Захват запущен (worklet загружен и подключён). Отклоняется, если загрузить не вышло. */
  readonly ready: Promise<void>;
  /** Остановить и отключиться от источника. */
  stop(): void;
}

/**
 * Слушать source и определять ноту.
 * onReading вызывается на каждый разобранный кадр (~90 раз в секунду):
 *   r — показание, t — время по часам AudioContext (сек), когда последний отсчёт этого кадра вошёл в граф
 *   (задержка самого микрофона сюда не входит — её учитывает калибровка).
 * Возвращается сразу: tracker уже есть, звук пойдёт, когда загрузится worklet.
 */
export function startPitchInput(
  ctx: AudioContext,
  source: AudioNode,
  onReading?: (r: TunerReading, t: number) => void,
  opts: Partial<TrackerOptions> = {},
): PitchInput {
  const sr = ctx.sampleRate;
  const tracker = new PitchTracker(sr, opts);
  const capture = startCapture(ctx, source, (chunk) => {
    // номер отсчёта контекста = номер отсчёта трекера + base (пересчитываем каждый раз: дыры в потоке не копятся)
    const base = chunk.frame - tracker.samplesSeen;
    tracker.push(chunk.samples, onReading ? (r, end) => onReading(r, (base + end) / sr) : undefined);
  });
  return { tracker, ready: capture.ready, stop: () => capture.stop() };
}
