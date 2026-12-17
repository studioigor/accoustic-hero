import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import pkg from '@tonejs/midi';
import { type Chart, validateChart } from '../../src/game/chart';
import { midiToFreq } from '../../src/game/music';
import { catalog } from '../../tools/catalog';
import { durationOf } from '../../tools/import/audio.mjs';
import { checkSongFolder } from '../../tools/lib/song-folder.mjs';
import { writeWav } from '../../tools/lib/wav.mjs';

const cli = resolve(import.meta.dirname, '../../tools/import/cli.mjs');
const hasFFmpeg = spawnSync('ffmpeg', ['-encoders'], { encoding: 'utf8' }).stdout?.includes('libopus')
  && spawnSync('ffprobe', ['-version']).status === 0;

let root: string;
function fixture() {
  root = mkdtempSync(join(tmpdir(), 'ah-library-'));
  const dir = join(root, 'test-track');
  mkdirSync(join(dir, 'stems'), { recursive: true });
  writeFileSync(join(dir, 'song.json'), JSON.stringify({ title: 'Test Track', bpm: 120 }));
  const midi = new pkg.Midi();
  const track = midi.addTrack();
  const rate = 44100;
  const buffer = new Float32Array(5 * rate);
  for (const [index, pitch] of [40, 45, 47, 50, 55, 59, 64, 67].entries()) {
    const time = (index + 1) * 0.5;
    track.addNote({ time, midi: pitch, duration: .4, velocity: .8 });
    for (let i = 0; i < .4 * rate; i++) {
      const phase = 2 * Math.PI * midiToFreq(pitch) * i / rate;
      buffer[Math.round(rate * time) + i] = (.3 * Math.sin(phase) + .1 * Math.sin(2 * phase)) * Math.exp(-7 * i / rate);
    }
  }
  writeFileSync(join(dir, 'guitar.mid'), midi.toArray());
  writeWav(join(dir, 'stems/guitar.wav'), rate, [buffer]);
  writeWav(join(dir, 'stems/drums.wav'), rate, [buffer, buffer]);
  return dir;
}

afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); });

describe('Импорт по папке', () => {
  it('пропускает повреждённый song.json только в режиме разработки', () => {
    fixture();
    const broken = join(root, 'broken');
    mkdirSync(broken);
    writeFileSync(join(broken, 'chart.json'), '{}');
    for (const text of ['{', 'null', '{"title":"A","bpm":0}']) {
      writeFileSync(join(broken, 'song.json'), text);
      expect(catalog(root).map(s => s.slug)).toEqual(['test-track']);
      expect(() => catalog(root, true)).toThrow(/broken\/song.json/);
    }
    writeFileSync(join(broken, 'song.json'), '{"title":"A","bpm":120}');
    expect(catalog(root)).toHaveLength(2);
  });

  it.runIf(hasFFmpeg)('ошибка кодирования не создаёт и не перезаписывает чарт', () => {
    const dir = fixture();
    const chart = join(dir, 'chart.json');
    mkdirSync(join(dir, 'backing.ogg')); // FFmpeg не может записать файл поверх каталога.
    const run = () => spawnSync(process.execPath, [cli, dir, '--no-bp', '--force'], { cwd: root, encoding: 'utf8' });
    const failed = run();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('backing.ogg');
    expect(existsSync(chart)).toBe(false);
    writeFileSync(chart, '{"title":"Свой чарт"}');
    expect(run().status).toBe(1);
    expect(readFileSync(chart, 'utf8')).toBe('{"title":"Свой чарт"}');
  });

  it.runIf(hasFFmpeg)('--skip-audio создаёт отчёт с предупреждением, если ещё нет дорожек', () => {
    const dir = fixture();
    const output = execFileSync(process.execPath, [cli, dir, '--no-bp', '--skip-audio'], { cwd: root, encoding: 'utf8' });
    expect(output).toContain('без --skip-audio');
    expect(readFileSync(join(dir, 'import-report.md'), 'utf8')).toContain('Нет аудио для игры');
    expect(existsSync(join(dir, 'chart.json'))).toBe(true);
    expect(existsSync(join(dir, 'guitar.ogg'))).toBe(false);
  });

  it('проверяет WAV и сообщает о несовпадении частот', () => {
    const dir = fixture();
    expect(checkSongFolder(dir).errors).toEqual([]);
    writeWav(join(dir, 'stems/drums.wav'), 48000, [new Float32Array(48000 * 5)]);
    expect(checkSongFolder(dir).errors.join()).toContain('48000 Гц');
  });

  it.runIf(hasFFmpeg)('импортирует WAV и MIDI без сети, сохраняет ручные правки и не публикует исходники', () => {
    const dir = fixture();
    const run = (...flags: string[]) => execFileSync(process.execPath, [cli, dir, '--no-bp', ...flags], { cwd: root });
    run();
    const chartPath = join(dir, 'chart.json');
    const chart: Chart = JSON.parse(readFileSync(chartPath, 'utf8'));
    expect(validateChart(chart)).toEqual([]);
    expect(chart.levels.hard).toHaveLength(8);
    expect(durationOf(join(dir, 'preview.ogg'))).toBeCloseTo(5, 1);
    expect(durationOf(join(dir, 'backing-75.ogg'))).toBeCloseTo(5 / .75, 1);
    expect(durationOf(join(dir, 'guitar-50.ogg'))).toBeCloseTo(10, 1);
    const files = catalog(root, true)[0].files;
    expect(files).toHaveLength(7);
    expect(files.every(name => name === 'chart.json' || name.endsWith('.ogg') && name !== 'preview.ogg')).toBe(true);
    const custom = JSON.stringify({ ...chart, title: 'Custom' });
    writeFileSync(chartPath, custom);
    run('--skip-audio');
    expect(readFileSync(chartPath, 'utf8')).toEqual(custom);
    run('--skip-audio', '--force');
    expect(JSON.parse(readFileSync(chartPath, 'utf8')).title).toBe('Test Track');
    rmSync(join(dir, 'backing-75.ogg'));
    expect(() => catalog(root, true)).toThrow(/backing-75/);
  });
});
