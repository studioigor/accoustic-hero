// Вход гитары — только микрофон. Браузерную «обработку» голоса выключаем:
// эхоподавление, шумодав и автогромкость портят сигнал гитары.

export const MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 1,
};

export interface MicInput {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  deviceLabel: string;
  stop(): void;
}

export async function openMic(ctx: AudioContext, deviceId?: string): Promise<MicInput> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { ...MIC_CONSTRAINTS, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
    video: false,
  });
  const source = ctx.createMediaStreamSource(stream);
  const track = stream.getAudioTracks()[0];
  return {
    stream,
    source,
    deviceLabel: track?.label ?? 'микрофон',
    stop() { stream.getTracks().forEach((t) => t.stop()); source.disconnect(); },
  };
}

/** Список входов (названия видны только после разрешения на микрофон). */
export async function listInputs(): Promise<MediaDeviceInfo[]> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === 'audioinput');
}
