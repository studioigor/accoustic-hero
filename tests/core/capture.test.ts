import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptureMessage } from '../../src/audio/capture-worklet';
import { startCapture } from '../../src/audio/capture';

afterEach(() => vi.unstubAllGlobals());

describe('AudioWorklet', () => {
  it('передаёт сэмплы первого канала и время, заполняет паузы тишиной, останавливается', async () => {
    const sent: CaptureMessage[] = [];
    class ProcessorBase {
      port = {
        onmessage: (_: {data: string}) => {},
        postMessage: (message: CaptureMessage) => sent.push(message),
      };
    }
    interface Processor extends ProcessorBase { process(inputs: Float32Array[][]): boolean }
    let create!: () => Processor;
    vi.stubGlobal('AudioWorkletProcessor', ProcessorBase);
    vi.stubGlobal('registerProcessor', (name: string, Constructor: new () => Processor) => {
      expect(name).toBe('capture-processor');
      create = () => new Constructor();
    });
    await import('../../src/audio/capture-worklet');
    const processor = create();
    for (let i = 0; i < 8; i++) {
      vi.stubGlobal('currentFrame', 4096 + i * 128);
      const channels = [new Float32Array(128).fill((i + 1) / 8), new Float32Array(128).fill(-1)];
      expect(processor.process(i === 1 ? [] : [channels])).toBe(true);
    }
    expect(sent.map(message => message.frame)).toEqual([4096, 4608]);
    expect(sent[0].samples).toHaveLength(512);
    expect(sent[0].samples[0]).toBe(0.125);
    expect(sent[0].samples[128]).toBe(0);
    expect(sent[1].samples[511]).toBe(1);
    processor.port.onmessage({ data: 'stop' });
    expect(processor.process([])).toBe(false);
  });

  it('делит загрузку модуля между захватами, выключает мониторинг и отцепляет микрофон', async () => {
    const addModule = vi.fn(async () => {});
    const mute = { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } };
    const ctx = { sampleRate: 48000, audioWorklet: { addModule }, createGain: () => mute, destination: {} };
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    class Node {
      port = { onmessage: null, postMessage: vi.fn() };
      connect = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('AudioWorkletNode', Node);
    const onChunk = vi.fn();
    const start = () => startCapture(ctx as unknown as AudioContext, source as unknown as AudioNode, onChunk);
    const live = start();
    const cancelled = start();
    cancelled.stop();
    await Promise.all([live.ready, cancelled.ready]);
    expect(cancelled.node).toBeNull();
    expect(addModule).toHaveBeenCalledOnce();
    expect(source.connect).toHaveBeenCalledOnce();
    expect(mute.gain.value).toBe(0);
    const samples = new Float32Array(128);
    live.node!.port.onmessage!(new MessageEvent('message', { data: { samples, frame: 24000 } }));
    expect(onChunk).toHaveBeenCalledWith({ samples, frame: 24000, time: 0.5, sampleRate: 48000 });
    live.stop();
    live.stop();
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(live.node!.port.onmessage).toBeNull();
    expect(live.node!.port.postMessage).toHaveBeenCalledWith('stop');
  });
});
