// Шаг 3 импорта, запасной источник нот: Basic Pitch (Spotify) распознаёт ноты прямо из guitar.wav.
// Модель считается на чистом tfjs с бэкендом wasm (tfjs-node под Node 25 не собирается) и грузится с диска
// своим обработчиком — без сети. Сырой ответ модели (две таблицы «кадр × нота») кэшируется: он медленный.
//
// Сырой ответ храним в одном формате и в кэше, и в фикстурах тестов: gzip от
//   [uint32 длина заголовка][JSON-заголовок][uint8 frames: кадры×88][uint8 onsets: кадры×88]
// (вероятности 0…1 округлены до 1/255 — порогам 0,3 и 0,5 этого хватает с запасом).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DEFAULT_PARAMS } from './params.mjs';

const require = createRequire(import.meta.url);
export const BP_SAMPLE_RATE = 22050;
export const BP_FPS = Math.floor(22050 / 256); // 86 кадров в секунду — так считает сама библиотека
export const BP_PITCHES = 88;                  // от A0 (midi 21)
export const BP_MIDI_OFFSET = 21;
const MODEL_VERSION = 'basic-pitch-ts-1.0.1';

/** Сырой ответ → байты (для кэша и фикстур). */
export function packRaw(raw) {
  const head = Buffer.from(JSON.stringify({ v: 1, model: raw.model ?? MODEL_VERSION, frames: raw.nFrames, pitches: BP_PITCHES, fps: BP_FPS, seconds: raw.seconds ?? null }));
  const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  return gzipSync(Buffer.concat([len, head, Buffer.from(raw.frames.buffer, raw.frames.byteOffset, raw.frames.byteLength), Buffer.from(raw.onsets.buffer, raw.onsets.byteOffset, raw.onsets.byteLength)]), { level: 9 });
}

/** Байты → сырой ответ { nFrames, frames:Uint8Array, onsets:Uint8Array }. */
export function unpackRaw(buf) {
  const b = gunzipSync(buf);
  const hl = b.readUInt32LE(0);
  const head = JSON.parse(b.subarray(4, 4 + hl).toString());
  const size = head.frames * head.pitches;
  const frames = new Uint8Array(b.buffer, b.byteOffset + 4 + hl, size).slice();
  const onsets = new Uint8Array(b.buffer, b.byteOffset + 4 + hl + size, size).slice();
  return { nFrames: head.frames, frames, onsets, model: head.model, seconds: head.seconds };
}

let loaded = null;
async function loadModel() {
  if (loaded) return loaded;
  const tf = require('@tensorflow/tfjs');
  let backend = 'cpu';
  try {
    const wasm = require('@tensorflow/tfjs-backend-wasm');
    wasm.setWasmPaths(join(dirname(require.resolve('@tensorflow/tfjs-backend-wasm/package.json')), 'dist') + '/');
    if (await tf.setBackend('wasm')) backend = 'wasm';
  } catch { /* останемся на чистом JS — медленнее, но работает */ }
  if (backend === 'cpu') await tf.setBackend('cpu');
  await tf.ready();
  const modelDir = join(dirname(require.resolve('@spotify/basic-pitch/package.json')), 'model');
  const json = JSON.parse(readFileSync(join(modelDir, 'model.json'), 'utf8'));
  const weights = Buffer.concat(json.weightsManifest.flatMap((g) => g.paths.map((p) => readFileSync(join(modelDir, p)))));
  const handler = {
    load: async () => ({
      modelTopology: json.modelTopology, format: json.format, generatedBy: json.generatedBy, convertedBy: json.convertedBy,
      weightSpecs: json.weightsManifest.flatMap((g) => g.weights),
      weightData: weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.byteLength),
    }),
  };
  const model = await tf.loadGraphModel(handler);
  loaded = { model, backend, tf };
  return loaded;
}

// Окна модели — те же числа, что в @spotify/basic-pitch (inference.js): 2 секунды с перекрытием в 30 кадров.
const HOP = 256, OVERLAP_FRAMES = 30;
const WIN = BP_SAMPLE_RATE * 2 - HOP;          // 43 844 отсчёта
const OVERLAP = OVERLAP_FRAMES * HOP;           // 7 680
const WIN_HOP = WIN - OVERLAP;                  // 36 164

/**
 * Прогон модели: x — моно 22050 Гц. Возвращает сырой ответ. Долго: на минуту звука — десятки секунд.
 * Нарезку на окна делаем сами, а не через BasicPitch.evaluateModel: та режет через tf.signal.frame,
 * а он на бэкенде wasm падает («Unknown dtype undefined» в ядре Fill).
 */
export async function runModel(x, onProgress = null) {
  const { model, backend, tf } = await loadModel();
  const t0 = Date.now();
  const padded = new Float32Array(OVERLAP / 2 + x.length);
  padded.set(x, OVERLAP / 2);
  const nWin = Math.max(1, Math.ceil(Math.max(0, padded.length - WIN) / WIN_HOP) + 1);
  const nFrames = Math.floor(x.length * (BP_FPS / BP_SAMPLE_RATE));
  const frames = new Uint8Array(nFrames * BP_PITCHES), onsets = new Uint8Array(nFrames * BP_PITCHES);
  let done = 0;
  for (let w = 0; w < nWin && done < nFrames; w++) {
    onProgress?.(w / nWin);
    const chunk = new Float32Array(WIN);
    chunk.set(padded.subarray(w * WIN_HOP, Math.min(padded.length, w * WIN_HOP + WIN)));
    const input = tf.tensor(chunk, [1, WIN, 1]);
    const [fr, on] = model.execute(input, ['Identity_1', 'Identity_2']); // frames, onsets
    const [fa, oa] = [await fr.data(), await on.data()];
    const rows = fr.shape[1];
    input.dispose(); fr.dispose(); on.dispose();
    for (let r = OVERLAP_FRAMES / 2; r < rows - OVERLAP_FRAMES / 2 && done < nFrames; r++, done++) {
      for (let j = 0; j < BP_PITCHES; j++) {
        frames[done * BP_PITCHES + j] = Math.max(0, Math.min(255, Math.round(fa[r * BP_PITCHES + j] * 255)));
        onsets[done * BP_PITCHES + j] = Math.max(0, Math.min(255, Math.round(oa[r * BP_PITCHES + j] * 255)));
      }
    }
  }
  onProgress?.(1);
  return { nFrames: done, frames: frames.subarray(0, done * BP_PITCHES), onsets: onsets.subarray(0, done * BP_PITCHES), model: MODEL_VERSION, seconds: (Date.now() - t0) / 1000, backend };
}

/**
 * Сырой ответ для файла: из кэша или прогоном модели. decode(path, sr) — как прочитать звук (ffmpeg).
 * cacheDir — обычно .cache/basic-pitch в корне репы.
 */
export async function rawForFile(wavPath, cacheDir, decode, log = null) {
  const hash = createHash('sha1').update(readFileSync(wavPath)).update(MODEL_VERSION).digest('hex').slice(0, 20);
  const file = join(cacheDir, `${hash}.bp.gz`);
  if (existsSync(file)) return { ...unpackRaw(readFileSync(file)), cached: true, cacheFile: file };
  const x = decode(wavPath, BP_SAMPLE_RATE);
  let last = 0;
  const raw = await runModel(x, (p) => { if (log && p - last >= 0.25) { last = p; log(`    Basic Pitch: ${Math.round(p * 100)} %`); } });
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(file, packRaw(raw));
  return { ...raw, cached: false, cacheFile: file };
}

/**
 * Сырой ответ → ноты { midi, t, dur, vel }. Чистая функция (её и зовут тесты на фикстурах).
 * Пороги — параметры чистки: bpOnset, bpFrame, bpMinLen.
 */
export function notesFromRaw(raw, params = {}) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const { outputToNotesPoly, noteFramesToTime } = require('@spotify/basic-pitch');
  const rows = (u8) => { const out = new Array(raw.nFrames); for (let i = 0; i < raw.nFrames; i++) { const r = new Array(BP_PITCHES); for (let j = 0; j < BP_PITCHES; j++) r[j] = u8[i * BP_PITCHES + j] / 255; out[i] = r; } return out; };
  const ev = outputToNotesPoly(rows(raw.frames), rows(raw.onsets), p.bpOnset, p.bpFrame, p.bpMinLen, true, null, null, true);
  return noteFramesToTime(ev).map((n) => ({ midi: n.pitchMidi, t: n.startTimeSeconds, dur: n.durationSeconds, vel: Math.max(0, Math.min(1, n.amplitude)) }))
    .sort((a, b) => a.t - b.t || a.midi - b.midi);
}
