import { writeFileSync } from 'node:fs';

/** Запись 16-бит PCM. channels — массив Float32Array одной длины. */
export function writeWav(path, sampleRate, channels) {
  const nch = channels.length, len = channels[0].length;
  const buf = Buffer.alloc(44 + len * nch * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + len * nch * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(nch, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * nch * 2, 28); buf.writeUInt16LE(nch * 2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(len * nch * 2, 40);
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < nch; c++) {
    const v = Math.max(-1, Math.min(1, channels[c][i]));
    buf.writeInt16LE(Math.round(v * 32767), o); o += 2;
  }
  writeFileSync(path, buf);
}
