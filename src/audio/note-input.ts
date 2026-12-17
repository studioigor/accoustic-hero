// Поток нот в браузере: узел Web Audio (микрофон или запись) → сэмплы → NoteStream → события.
// Обвязка по образцу tuner-input.ts: сэмплы снимает AudioWorklet (capture.ts), детектор крутится в главном потоке
// прямо в обработчике сообщений (не в rAF), время во всех событиях — по часам AudioContext.
//
// Куски берём по 128 отсчётов (один блок AudioWorklet, 2,7–2,9 мс), а не по 512, как тюнер: NoteStream проверяет
// высоту каждые 128 отсчётов, и с кусками по 512 событие ждало бы конца куска — до 8 мс лишней задержки.

import { startCapture } from './capture';
import { NoteStream, type AttackEvent, type ChordHeard, type NoteEvent, type NoteStreamDebug, type NoteStreamFrame, type NoteStreamHandlers, type NoteStreamOptions } from './note-stream';

/** Какие ноты (MIDI) игра ждёт рядом с атакой в момент attackTime (часы AudioContext). Пусто или null — никаких. */
export type ExpectFn = (attackTime: number) => readonly number[] | null | undefined;

/**
 * Какие аккорды игра ждёт рядом с атакой в момент attackTime (часы AudioContext): список кандидатов,
 * у каждого свои ноты (MIDI). Пусто или null — аккордов не ждём.
 */
export type ExpectChordsFn = (attackTime: number) => readonly (readonly number[])[] | null | undefined;

export interface NoteInputOptions extends Partial<NoteStreamOptions> {
  /** Размер куска захвата, отсчёты (кратно 128). По умолчанию 128. */
  chunkSize?: number;
  /** Копить ноты и аккорды до вызова drain(). Не влияет на обычные обработчики событий. */
  queue?: boolean;
  /**
   * Какие ноты (MIDI) игра ждёт рядом с атакой. Здесь attackTime —
   * по часам AudioContext, как время во всех событиях (в самом NoteStream — секунды потока). Обычно это
   * `(t) => judge.expected(t − songZero − inputOffsetMs / 1000)`.
   */
  expect?: ExpectFn;
  /**
   * Какие аккорды игра ждёт рядом с атакой. Здесь attackTime — по часам AudioContext.
   * Обычно это `(t) => judge.expectedChords(t − songZero − inputOffsetMs / 1000)`. Ответ приходит в onChord.
   */
  expectChords?: ExpectChordsFn;
}

export interface NoteInput {
  /** Поток нот. opts содержит пороги, tracker хранит состояние тюнера. */
  readonly stream: NoteStream;
  /** Захват запущен (worklet загружен и подключён). Отклоняется, если загрузить не вышло. */
  readonly ready: Promise<void>;
  /** Конец обработанного звука в секундах AudioContext. До первого блока — время запуска захвата. */
  readonly processedUntil: number;
  /** Забрать события, накопленные с предыдущего вызова, в порядке атак. Требует опции queue. */
  drain(): (NoteEvent | ChordHeard)[];
  /**
   * Задать или сменить подсказку «что игра ждёт сейчас» на ходу (null — убрать). То же, что opts.expect:
   * attackTime — по часам AudioContext. Удобно, когда судья создаётся позже, чем включается микрофон.
   */
  setExpect(fn: ExpectFn | null): void;
  /**
   * Задать или сменить подсказку «какие аккорды игра ждёт сейчас» на ходу (null — убрать: тогда детектор
   * удара боя и проверка аккорда выключаются и времени не тратят). attackTime — по часам AudioContext.
   */
  setExpectChords(fn: ExpectChordsFn | null): void;
  /** Остановить и отключиться от источника. */
  stop(): void;
}

/**
 * Слушать source и выдавать события нот.
 *   onNote   — сыграна нота: time — момент атаки, confirmedAt — когда детектор это понял;
 *   onAttack — каждая сильная атака, в том числе отклонённая (стук, скрип) — с причиной;
 *   onFrame  — ~90 раз в секунду: громкость, огибающая атаки и её порог, звучащая нота;
 *   onChord  — удар проверен на аккорд, который ждёт игра (нужна подсказка expectChords): time — момент
 *              атаки, found / missing — какие ноты аккорда нашлись, scores — оценка каждой 0…1.
 * Все времена — секунды по часам AudioContext (та же шкала, что ctx.currentTime): момент, когда звук вошёл в граф.
 * Задержка самого микрофона сюда не входит — её учитывает калибровка.
 * opts.expect — подсказка «что игра ждёт сейчас»: в сомнительном случае поток проверяет именно эти ноты.
 * Возвращается сразу: stream уже есть, звук пойдёт, когда загрузится worklet.
 */
export function startNoteInput(
  ctx: AudioContext,
  source: AudioNode,
  handlers: NoteStreamHandlers = {},
  opts: NoteInputOptions = {},
): NoteInput {
  const sr = ctx.sampleRate;
  const { chunkSize = 128, queue = false, expect, expectChords, ...streamOpts } = opts;
  let processedUntil = ctx.currentTime;
  let pending: (NoteEvent | ChordHeard)[] = [];
  // сдвиг шкалы потока (секунды от его начала) к часам контекста; пересчитывается на каждом куске: дыры не копятся
  let base = 0;
  // Поток спрашивает «что ждём?» в своих секундах — переводим в часы контекста, как и время событий.
  // Если expectFn не задана, детектор определяет высоту без подсказок от игры.
  let expectFn: ExpectFn | null = expect ?? null;
  const stream = new NoteStream(sr, { ...streamOpts, expect: (t: number) => (expectFn ? expectFn(t + base) : null) });
  // Аккорды: пока подсказки нет, опции у потока нет вовсе — он не запускает ни детектор удара, ни проверку.
  const setExpectChords = (fn: ExpectChordsFn | null) => { stream.opts.expectChords = fn ? (t: number) => fn(t + base) : undefined; };
  setExpectChords(expectChords ?? null);
  const wrapped: NoteStreamHandlers = {
    onNote: queue || handlers.onNote ? (e: NoteEvent) => {
      e.time += base; e.confirmedAt += base;
      if (queue) pending.push(e);
      handlers.onNote?.(e);
    } : undefined,
    onAttack: handlers.onAttack && ((a: AttackEvent) => { a.time += base; a.decidedAt += base; handlers.onAttack!(a); }),
    onFrame: handlers.onFrame && ((f: NoteStreamFrame) => { f.time += base; handlers.onFrame!(f); }),
    onDebug: handlers.onDebug && ((d: NoteStreamDebug) => { d.time += base; d.attackTime += base; handlers.onDebug!(d); }),
    onChord: queue || handlers.onChord ? (e: ChordHeard) => {
      e.time += base; e.confirmedAt += base;
      if (queue) pending.push(e);
      handlers.onChord?.(e);
    } : undefined,
  };
  const capture = startCapture(ctx, source, (chunk) => {
    base = (chunk.frame - stream.samplesSeen) / sr;
    stream.push(chunk.samples, wrapped);
    // Часы контекста могут опережать ещё не доставленные сообщения AudioWorklet.
    processedUntil = (chunk.frame + chunk.samples.length) / sr;
  }, { chunkSize });
  return {
    stream, ready: capture.ready,
    get processedUntil() { return processedUntil; },
    drain() {
      // Проверка аккорда длится дольше распознавания одиночной ноты.
      // При равном времени сохраняем порядок кандидатов одного и того же удара.
      const batch = pending;
      pending = [];
      return batch.sort((a, b) => a.time - b.time);
    },
    setExpect: (fn) => { expectFn = fn; },
    setExpectChords,
    stop: () => { capture.stop(); pending.length = 0; },
  };
}
