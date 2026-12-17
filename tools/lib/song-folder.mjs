// Проверка метаданных и исходных WAV перед импортом песни.
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Читает только заголовок WAV: частота, каналы, биты, длина — без загрузки всего файла (стем на 4 минуты — это 70 МБ).
 * Понимает PCM 16/24/32 бита, float, WAVE_FORMAT_EXTENSIBLE, лишние блоки (LIST, bext, JUNK) и «потоковый» WAV без длины.
 */
export function wavInfo(path) {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const head = Buffer.alloc(12);
    readSync(fd, head, 0, 12, 0);
    const riff = head.toString('ascii', 0, 4);
    if ((riff !== 'RIFF' && riff !== 'RF64') || head.toString('ascii', 8, 12) !== 'WAVE') throw new Error('это не WAV');
    let pos = 12, fmt = null, dataSize = -1;
    const ch = Buffer.alloc(8);
    while (pos + 8 <= size) {
      readSync(fd, ch, 0, 8, pos);
      const id = ch.toString('ascii', 0, 4), len = ch.readUInt32LE(4);
      if (id === 'fmt ') {
        const b = Buffer.alloc(Math.min(len, 40));
        readSync(fd, b, 0, b.length, pos + 8);
        let format = b.readUInt16LE(0);
        if (format === 0xfffe && b.length >= 26) format = b.readUInt16LE(24); // настоящий формат лежит в расширении
        fmt = { format, channels: b.readUInt16LE(2), sampleRate: b.readUInt32LE(4), bits: b.readUInt16LE(14), blockAlign: b.readUInt16LE(12) };
      } else if (id === 'data') {
        // длина 0 или 0xFFFFFFFF — файл писали потоком: данные идут до конца файла
        dataSize = len === 0 || len === 0xffffffff || pos + 8 + len > size ? size - pos - 8 : len;
        break;
      }
      pos += 8 + len + (len & 1);
    }
    if (!fmt) throw new Error('в WAV нет блока fmt');
    if (dataSize < 0) throw new Error('в WAV нет звука (блока data)');
    const frame = fmt.blockAlign || (fmt.channels * fmt.bits / 8);
    const frames = Math.floor(dataSize / frame);
    return { channels: fmt.channels, sampleRate: fmt.sampleRate, bits: fmt.bits, float: fmt.format === 3, frames, duration: frames / fmt.sampleRate };
  } finally { closeSync(fd); }
}

/** То же через ffprobe — запасной путь для файлов, которые свой разбор не понял. */
function probeInfo(path) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,channels,bits_per_sample,duration', '-of', 'json', path], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  const s = JSON.parse(out).streams?.[0];
  if (!s) throw new Error('нет звуковой дорожки');
  const sampleRate = Number(s.sample_rate), duration = Number(s.duration);
  return { channels: Number(s.channels), sampleRate, bits: Number(s.bits_per_sample) || 0, float: /^pcm_f/.test(s.codec_name), frames: Math.round(duration * sampleRate), duration };
}

const AUDIO_NOT_WAV = /\.(mp3|flac|aiff?|m4a|ogg|opus|aac|wma)$/i;
const LOOKS_LIKE_GUITAR = /guitar|gtr|гитар/i;
/** Разница длин стемов: до этого молчим, до второго — предупреждаем, дальше — ошибка (сек). */
export const LENGTH_OK = 0.05, LENGTH_WARN = 1;

/** @returns {{errors:string[], warnings:string[], stems:string[], guitar:string|null, meta:any, infos:Record<string, any>}} */
export function checkSongFolder(dir) {
  const errors = [], warnings = [];
  let meta = null;
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return { errors: [`нет папки ${dir}`], warnings, stems: [], guitar: null, meta, infos: {} };
  if (!existsSync(join(dir, 'song.json'))) errors.push('нет song.json — создай файл с названием и темпом: {"title": "Название", "bpm": 96}');
  else {
    try { meta = JSON.parse(readFileSync(join(dir, 'song.json'), 'utf8').replace(/^﻿/, '')); } catch (e) { errors.push(`song.json не читается (${e.message}) — должно быть так: {"title": "Название", "bpm": 96}`); }
    if (!errors.length && (!meta || typeof meta !== 'object' || Array.isArray(meta))) { errors.push('song.json — не объект; должно быть так: {"title": "Название", "bpm": 96}'); meta = null; }
    if (meta && (typeof meta.title !== 'string' || !meta.title.trim())) errors.push('в song.json нет title (название песни в кавычках)');
    if (meta && typeof meta.bpm === 'string' && Number(meta.bpm) > 0) { warnings.push(`в song.json bpm записан в кавычках ("${meta.bpm}") — прочитал как число`); meta = { ...meta, bpm: Number(meta.bpm) }; }
    if (meta && !(typeof meta.bpm === 'number' && meta.bpm > 0)) errors.push('в song.json нет bpm (темп числом)');
    else if (meta && (meta.bpm < 40 || meta.bpm > 240)) warnings.push(`темп ${meta.bpm} BPM выглядит странно — проверь song.json`);
  }
  const stemsDir = join(dir, 'stems');
  const listWav = (d) => (existsSync(d) ? readdirSync(d).filter((f) => f.toLowerCase().endsWith('.wav') && !f.startsWith('.') && statSync(join(d, f)).isFile()) : []);
  const stems = listWav(stemsDir).sort((a, b) => a.localeCompare(b));
  if (!existsSync(stemsDir)) {
    const loose = listWav(dir);
    errors.push(loose.length ? `нет папки stems/ — вижу WAV прямо в папке песни (${loose.slice(0, 3).map((f) => `\`${f}\``).join(', ')}): переложи их в stems/` : 'нет папки stems/ с дорожками в формате WAV');
  }
  // гитара: guitar.wav (регистр букв не важен)
  const guitar = stems.find((f) => f === 'guitar.wav') ?? stems.find((f) => f.toLowerCase() === 'guitar.wav') ?? null;
  if (!guitar && existsSync(stemsDir)) {
    const like = stems.filter((f) => LOOKS_LIKE_GUITAR.test(f));
    const notWav = readdirSync(stemsDir).filter((f) => AUDIO_NOT_WAV.test(f) && /^guitar\./i.test(f));
    if (like.length === 1) errors.push(`нет stems/guitar.wav; вижу \`${like[0]}\` — похоже, это он, переименуй в guitar.wav`);
    else if (like.length > 1) errors.push(`нет stems/guitar.wav; вижу ${like.map((f) => `\`${f}\``).join(' и ')} — выбери гитарную дорожку и переименуй в guitar.wav`);
    else if (notWav.length) errors.push(`нет stems/guitar.wav; вижу \`${notWav[0]}\` — нужен WAV`);
    else if (stems.length) errors.push(`нет stems/guitar.wav; в stems/ лежат ${stems.slice(0, 6).map((f) => `\`${f}\``).join(', ')} — гитарную дорожку переименуй в guitar.wav`);
    else errors.push('нет stems/guitar.wav — в stems/ нет ни одного WAV');
  }
  if (existsSync(stemsDir)) {
    const other = readdirSync(stemsDir).filter((f) => AUDIO_NOT_WAV.test(f) && !f.startsWith('.'));
    if (other.length) warnings.push(`в stems/ есть не-WAV (${other.slice(0, 3).map((f) => `\`${f}\``).join(', ')}) — в минусовку они не попадут`);
  }
  if (guitar && stems.length < 2) warnings.push('кроме гитары нет других дорожек — минусовка будет пустой');
  const infos = {};
  for (const s of stems) {
    try { infos[s] = wavInfo(join(stemsDir, s)); }
    catch (e) {
      try { infos[s] = probeInfo(join(stemsDir, s)); }
      catch { errors.push(`stems/${s} не читается: ${e.message}`); }
    }
    if (infos[s] && !(infos[s].frames > 0)) { errors.push(`stems/${s} пустой — в нём нет звука`); }
  }
  const ref = guitar ? infos[guitar] : null;
  if (ref) for (const [s, i] of Object.entries(infos)) {
    if (s === guitar) continue;
    if (i.sampleRate !== ref.sampleRate) errors.push(`stems/${s}: частота ${i.sampleRate} Гц, а у гитары ${ref.sampleRate} Гц — дорожки должны быть из одной выгрузки (Export → Multitracks)`);
    const d = Math.abs(i.duration - ref.duration);
    if (d > LENGTH_WARN) errors.push(`stems/${s}: длина ${i.duration.toFixed(2)} с, а у гитары ${ref.duration.toFixed(2)} с — дорожки разъедутся. Перед экспортом ничего не двигай и не обрезай на таймлайне`);
    else if (d > LENGTH_OK) warnings.push(`stems/${s}: длина ${i.duration.toFixed(2)} с, у гитары ${ref.duration.toFixed(2)} с (разница ${d.toFixed(2)} с) — принял, короткую дополню тишиной`);
  }
  if (ref && ref.duration < 10) warnings.push(`гитарная дорожка всего ${ref.duration.toFixed(1)} с — это точно вся песня?`);
  if (!existsSync(join(dir, 'guitar.mid'))) warnings.push('нет guitar.mid — ноты будут распознаваться из guitar.wav (Basic Pitch)');
  return { errors, warnings, stems, guitar, meta, infos };
}
