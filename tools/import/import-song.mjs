// Импорт одной песни с диска. Расчёт уровней и обработка нот в pipeline.mjs.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { checkSongFolder } from '../lib/song-folder.mjs';
import { writeWav } from '../lib/wav.mjs';
import { readMidiNotes } from './midi.mjs';
import { makeChart } from './pipeline.mjs';
import { stringifyChart } from './chart-json.mjs';
import { buildReport } from './report.mjs';
import { decodeMono, encodeOgg, mixPreview, mixToWav, peakDb, safeGainDb, stretchToWav } from './audio.mjs';
import { onsetEnvelopes, tempoBias } from './onsets.mjs';

/** Частота, на которой разбираем звук гитары (атаки): любые входные 44,1/48 кГц приводятся к ней. */
export const ANALYSIS_SR = 44100;

/** Контрольный сигнал с ударной атакой для сверки нот на слух. */
function renderPreview(chart, file, duration) {
  const rate = 44100;
  const signal = new Float32Array(Math.ceil(duration * rate));
  for (const event of chart.levels.hard) {
    const start = Math.max(0, Math.round(event.t * rate));
    const length = Math.round(Math.min(1.5, Math.max(0.12, event.dur)) * rate);
    const gain = 0.32 / Math.sqrt(event.notes.length);
    for (const { midi } of event.notes) {
      const step = 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / rate;
      for (let i = 0; i < length && start + i < signal.length; i++) {
        const envelope = Math.min(1, i / 48, (length - i) / 441) * Math.exp(-4 * i / rate);
        signal[start + i] += gain * envelope * (Math.sin(step * i) + 0.24 * Math.sin(4 * step * i));
      }
    }
  }
  writeWav(file, rate, [signal]);
}

/**
 * @param {string} dir папка песни
 * @param {{ force?:boolean, noMidi?:boolean, noBp?:boolean, skipAudio?:boolean, params?:object, command?:string,
 *           cacheDir?:string, log?:(s:string)=>void }} opts
 */
export async function importSong(dir, opts = {}) {
  const log = opts.log ?? ((s) => console.log(s));
  dir = resolve(dir);
  const slug = basename(dir);
  // --- шаг 1: проверка входа ---
  const check = checkSongFolder(dir);
  if (check.errors.length) {
    const err = new Error(`песня не прошла проверку:\n${check.errors.map((e) => `    - ${e}`).join('\n')}`);
    err.check = check;
    throw err;
  }
  for (const w of check.warnings) log(`  ! ${w}`);
  const stemsDir = join(dir, 'stems');
  const guitarWav = join(stemsDir, check.guitar);
  const otherNames = check.stems.filter((s) => s !== check.guitar);
  const duration = Math.max(...Object.values(check.infos).map((i) => i.duration));
  const sr = check.infos[check.guitar].sampleRate;

  // --- шаг 3: ноты ---
  const midiPath = join(dir, 'guitar.mid');
  const hasMidiFile = existsSync(midiPath);
  let midi = null;
  if (hasMidiFile && !opts.noMidi) {
    try { midi = readMidiNotes(midiPath); }
    catch (e) { log(`  ! guitar.mid не читается (${e.message}) — иду через распознавание`); }
    if (midi && !midi.notes.length) { log('  ! в guitar.mid нет нот — иду через распознавание'); midi = null; }
  }
  let bp = null, bpError = null;
  if (!midi && opts.noBp) throw new Error('для --no-bp нужен рабочий guitar.mid');
  if (!opts.noBp) {
    try {
      const { rawForFile, notesFromRaw } = await import('./basic-pitch.mjs');
      const cacheDir = opts.cacheDir ?? resolve(import.meta.dirname, '../../.cache/basic-pitch');
      const raw = await rawForFile(guitarWav, cacheDir, decodeMono, log);
      const notes = notesFromRaw(raw, opts.params);
      bp = { notes, cached: raw.cached, seconds: raw.seconds ?? 0, backend: raw.backend ?? '' };
      log(`  Basic Pitch: ${notes.length} нот${raw.cached ? ' (из кэша)' : `, ${raw.seconds.toFixed(1)} с`}`);
    } catch (e) {
      bpError = e.message.split('\n')[0];
      if (!midi) throw new Error(`нет нот: guitar.mid ${hasMidiFile ? 'не используется' : 'отсутствует'}, а Basic Pitch не запустился (${bpError})`);
      log(`  ! Basic Pitch не запустился (${bpError}) — сверки с записью не будет`);
    }
  }

  // --- шаги 4–5 и уровни ---
  const x = decodeMono(guitarWav, ANALYSIS_SR);
  const made = makeChart({
    title: check.meta.title, bpm: check.meta.bpm, duration, params: opts.params,
    midiNotes: midi ? midi.notes : null, bpNotes: bp ? bp.notes : null, audio: { x, sr: ANALYSIS_SR },
  });

  if (!made.chart.levels.hard.length) throw new Error('В гитарной партии не нашлось подходящих нот. Проверь дорожку и параметры импорта.');

  // --- шаг 6: chart.json (без --force не перезаписываем) ---
  const chartPath = join(dir, 'chart.json');
  const kept = existsSync(chartPath) && !opts.force;
  if (kept) log('  chart.json уже есть — оставлен как был: его могли править руками (перезаписать: --force)');
  // При повторном импорте превью строится с учётом ручных исправлений.
  let onDisk = made.chart;
  if (kept) { try { onDisk = JSON.parse(readFileSync(chartPath, 'utf8')); } catch (e) { log(`  ! старый chart.json не читается (${e.message}) — превью собрано по новому расчёту`); } }

  // --- шаги 2 и 7: аудио и превью ---
  let audio = null;
  if (!opts.skipAudio) {
    const tmp = mkdtempSync(join(tmpdir(), 'ah-import-'));
    try {
      const backWav = join(tmp, 'backing.wav'), gtrWav = join(tmp, 'guitar.wav');
      mixToWav(otherNames.map((s) => join(stemsDir, s)), backWav, duration, sr);
      mixToWav([guitarWav], gtrWav, duration, sr);
      const backPeak = peakDb(backWav), gtrPeak = peakDb(gtrWav);
      const backGain = safeGainDb(backPeak), gtrGain = safeGainDb(gtrPeak);
      encodeOgg(backWav, join(dir, 'backing.ogg'), { gainDb: backGain });
      encodeOgg(gtrWav, join(dir, 'guitar.ogg'), { gainDb: gtrGain });
      // Замедленные версии. atempo растягивает звук кусками и размазывает атаки: в замедленном файле они стоят на
      // 10–30 мс раньше, чем «время / скорость», причём у гитары и у барабанов по-разному. Меряем это смещение по
      // заметным атакам (обычная версия против замедленной) и сдвигаем каждый файл обратно — чтобы время чарта,
      // делённое на скорость, попадало на атаки.
      const slow = {};
      const envOf = (wav) => onsetEnvelopes(decodeMono(wav, ANALYSIS_SR), ANALYSIS_SR);
      const envBack = otherNames.length ? envOf(backWav) : null, envGtr = envOf(gtrWav);
      for (const [tempo, suffix] of [[0.75, '-75'], [0.5, '-50']]) {
        const row = {};
        for (const [name, wav, gain, env] of [['backing', backWav, backGain, envBack], ['guitar', gtrWav, gtrGain, envGtr]]) {
          const slowWav = join(tmp, `${name}${suffix}.wav`);
          stretchToWav(wav, slowWav, tempo);
          const bias = env ? tempoBias(env, envOf(slowWav), tempo) : { biasMs: 0, spreadMs: 0, used: 0 };
          const shiftMs = Math.abs(bias.biasMs) <= 60 ? -bias.biasMs : 0;
          encodeOgg(slowWav, join(dir, `${name}${suffix}.ogg`), { gainDb: gain, shiftMs, duration: duration / tempo });
          row[name] = { biasMs: bias.biasMs, spreadMs: bias.spreadMs, used: bias.used, shiftMs };
        }
        slow[suffix.slice(1)] = row;
      }
      audio = { backingStems: otherNames, backPeak, gtrPeak, backGain, gtrGain, slow, preview: false };
      try {
        const synthWav = join(tmp, 'synth.wav');
        renderPreview(onDisk, synthWav, duration);
        mixPreview(gtrWav, synthWav, join(dir, 'preview.ogg'), duration);
        audio.preview = true;
      } catch (e) {
        audio.previewError = e.message.split('\n')[0];
        log(`  ! preview.ogg не собран: ${audio.previewError}`);
      }
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  } else {
    const missing = Object.values(onDisk.audio ?? {}).filter(name => {
      const file = statSync(join(dir, name), { throwIfNoEntry: false });
      return !file?.isFile() || !file.size;
    });
    if (missing.length) {
      const warning = `Нет аудио для игры (${missing.join(', ')}). Запусти импорт ещё раз без --skip-audio.`;
      check.warnings.push(warning);
      log(`  ! ${warning}`);
    }
  }

  // Наличие chart.json служит признаком завершённого импорта в каталоге.
  // При ошибке FFmpeg сохраняем прежнюю разметку, даже если указан --force.
  if (!kept) writeFileSync(chartPath, stringifyChart(made.chart));

  // --- отчёт ---
  const report = buildReport({
    slug, command: opts.command ?? `npm run import-song -- songs/${slug}`, made, check, kept, audio,
    midiInfo: midi ? { notes: midi.notes.length, tracks: midi.tracks, tempos: midi.tempos } : null,
    midiSkipped: hasMidiFile && !!opts.noMidi,
    bpInfo: bp ? { notes: bp.notes.length, cached: bp.cached, seconds: bp.seconds, backend: bp.backend } : null,
    bpError,
  });
  writeFileSync(join(dir, 'import-report.md'), report);

  const c = made.chart.import;
  log(`  ноты: ${c.source}; событий: hard ${c.counts.hard}, medium ${c.counts.medium}, easy ${c.counts.easy}; сомнительных мест: ${made.doubts.length}`);
  log(`  отчёт: ${join(dir, 'import-report.md')}`);
  return { ...made, kept, check, audio, report };
}
