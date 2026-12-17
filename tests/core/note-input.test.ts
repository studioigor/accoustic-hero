import { expect, it, vi } from 'vitest';
import { startCapture, type CaptureChunk } from '../../src/audio/capture';
import { startNoteInput } from '../../src/audio/note-input';
import type { ChordHeard, NoteEvent } from '../../src/audio/note-stream';

vi.mock('../../src/audio/capture', () => ({ startCapture: vi.fn() }));

it('судья получает только обработанное время и одну очередь атак, даже если кадр опоздал', () => {
  let deliver!: (chunk: CaptureChunk) => void;
  vi.mocked(startCapture).mockImplementation((_ctx, _source, receive) => {
    deliver = receive;
    return { node: null, ready: Promise.resolve(), stop: vi.fn() };
  });
  const clock = { currentTime: 2, sampleRate: 48000 };
  const onNote = vi.fn(), onChord = vi.fn();
  const input = startNoteInput(clock as AudioContext, {} as AudioNode, { onNote, onChord }, { queue: true });
  clock.currentTime = 2.6;
  expect(input.processedUntil).toBe(2);
  // Ноту детектор выдал первой, но перед ней был аккорд с двумя вариантами аппликатуры.
  vi.spyOn(input.stream, 'push').mockImplementationOnce((_samples, handlers) => {
    handlers?.onNote?.({ time: .09, confirmedAt: .11, midi: 40 } as NoteEvent);
    for (const candidate of [0, 1]) {
      handlers?.onChord?.({ time: .02, confirmedAt: .13, candidate } as ChordHeard);
    }
    expect(input.processedUntil).toBe(2);
  });
  deliver({ samples: new Float32Array(9600), frame: 96000, time: 2, sampleRate: 48000 });
  expect(input.processedUntil).toBe(2.2);
  expect(input.drain()).toEqual([
    { time: 2.02, confirmedAt: 2.13, candidate: 0 },
    { time: 2.02, confirmedAt: 2.13, candidate: 1 },
    { time: 2.09, confirmedAt: 2.11, midi: 40 },
  ]);
  expect(input.drain()).toEqual([]);
  expect(onNote).toHaveBeenCalledOnce();
  expect(onChord).toHaveBeenCalledTimes(2);
  input.stop();
});
