// Шаги 2 и 7 импорта: всё, что делает ffmpeg. Минусовка, гитара, замедленные версии, превью.
// Звуковые дорожки хранятся в формате Ogg Opus.
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';

const FF = 'ffmpeg';
const run = (args) => execFileSync(FF, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 30 });

/** Что за файл: частота, каналы, длина, кодек — через ffprobe (понимает любые WAV: 16/24 бита, float, extensible). */
export function probe(path) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,channels,bits_per_sample,duration:format=duration', '-of', 'json', path], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  const j = JSON.parse(out);
  const s = j.streams?.[0];
  if (!s) throw new Error('в файле нет звуковой дорожки');
  const duration = Number(s.duration ?? j.format?.duration);
  return { codec: s.codec_name, sampleRate: Number(s.sample_rate), channels: Number(s.channels), bits: Number(s.bits_per_sample) || 0, duration, frames: Math.round(duration * Number(s.sample_rate)) };
}

/** Звук файла в моно с нужной частотой — для разбора (атаки, Basic Pitch). */
export function decodeMono(path, sampleRate) {
  const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-i', path, '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  if (r.error) throw new Error('Не удалось запустить ffmpeg. Установи FFmpeg и проверь PATH.');
  if (r.status !== 0) throw new Error(`ffmpeg не прочитал ${path}: ${r.stderr.toString().trim()}`);
  const b = r.stdout;
  return new Float32Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 4)).slice();
}

/** Пик файла в дБ (0 — потолок). Понимает float: у сведённой минусовки пик бывает выше нуля. */
export function peakDb(path) {
  const r = spawnSync(FF, ['-hide_banner', '-nostats', '-i', path, '-af', 'astats=measure_perchannel=none:measure_overall=Peak_level', '-f', 'null', '-'], { maxBuffer: 1 << 28 });
  const m = [...r.stderr.toString().matchAll(/Peak level dB:\s*(-?[\d.]+|-?inf)/g)].pop();
  if (!m) return -Infinity;
  return m[1].includes('inf') ? -Infinity : Number(m[1]);
}

/**
 * Сводит дорожки в один float-WAV длиной duration (стерео). Громкость не трогает (normalize=0) — пик меряется отдельно.
 * Пустой список — тишина.
 */
export function mixToWav(inputs, out, duration, sampleRate) {
  if (!inputs.length) {
    run(['-f', 'lavfi', '-i', `anullsrc=r=${sampleRate}:cl=stereo`, '-t', String(duration), '-c:a', 'pcm_f32le', out]);
    return;
  }
  const args = [];
  for (const f of inputs) args.push('-i', f);
  const pre = inputs.map((_, i) => `[${i}:a]aresample=${sampleRate},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`).join(';');
  const mix = inputs.length > 1 ? `${inputs.map((_, i) => `[a${i}]`).join('')}amix=inputs=${inputs.length}:normalize=0:duration=longest[m]` : '[a0]anull[m]';
  run([...args, '-filter_complex', `${pre};${mix};[m]apad=whole_dur=${duration}[o]`, '-map', '[o]', '-t', String(duration), '-c:a', 'pcm_f32le', out]);
}

/** Запас до потолка, дБ: Opus — кодек с потерями, после него пики чуть подрастают. */
export const HEADROOM_DB = 1.5;

/** Насколько убавить, чтобы пик не упёрся в потолок (0 — убавлять не надо). */
export const safeGainDb = (peak) => (peak > -HEADROOM_DB ? -(peak + HEADROOM_DB) : 0);

/** Замедление без смены высоты (ffmpeg atempo): WAV → WAV. tempo: 0.75, 0.5. */
export function stretchToWav(wav, out, tempo) {
  run(['-i', wav, '-af', `atempo=${tempo}`, '-c:a', 'pcm_f32le', out]);
}

/**
 * WAV → ogg (Opus). gainDb — убавить громкость; shiftMs — подвинуть звук: плюс — позже (тишина в начале),
 * минус — раньше (начало отрезается); duration — итоговая длина, сек.
 */
export function encodeOgg(wav, out, { gainDb = 0, shiftMs = 0, duration = 0, bitrate = '128k' } = {}) {
  const af = [];
  if (gainDb) af.push(`volume=${gainDb.toFixed(2)}dB`);
  if (shiftMs > 0.5) af.push(`adelay=delays=${shiftMs.toFixed(2)}:all=1`);
  else if (shiftMs < -0.5) af.push(`atrim=start=${(-shiftMs / 1000).toFixed(5)}`, 'asetpts=PTS-STARTPTS');
  if (duration) af.push(`apad=whole_dur=${duration}`);
  run(['-i', wav, ...(af.length ? ['-af', af.join(',')] : []), ...(duration ? ['-t', String(duration)] : []), '-c:a', 'libopus', '-b:a', bitrate, '-vbr', 'on', out]);
}

/** Точная длина готового файла, сек. */
export const durationOf = (path) => probe(path).duration;

/**
 * Превью: гитарный стем слева, синтез нот чарта справа и другим тембром — несовпадение слышно сразу.
 * guitarWav и synthWav — готовые WAV.
 */
export function mixPreview(guitarWav, synthWav, out, duration) {
  const fc = [
    '[0:a]aformat=sample_fmts=fltp:channel_layouts=mono,pan=stereo|c0=0.9*c0|c1=0.2*c0[g]',
    '[1:a]aformat=sample_fmts=fltp:channel_layouts=mono,pan=stereo|c0=0.2*c0|c1=0.9*c0[s]',
    `[g][s]amix=inputs=2:normalize=0:duration=longest,alimiter=limit=0.84,apad=whole_dur=${duration}[o]`,
  ].join(';');
  run(['-i', guitarWav, '-i', synthWav, '-filter_complex', fc, '-map', '[o]', '-t', String(duration), '-c:a', 'libopus', '-b:a', '128k', out]);
}
