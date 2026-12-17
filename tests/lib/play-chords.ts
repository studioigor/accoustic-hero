// Пропускаем тестовый трек через те же обработчики, что и в игре.
import { NoteStream, type ChordHeard, type NoteEvent, type NoteStreamOptions } from '../../src/audio/note-stream';
import type { ChartEvent, LevelName } from '../../src/game/chart';
import { DEFAULT_CONFIG, type GameConfig } from '../../src/game/config';
import { HitJudge, type Judgment, type JudgeOptions } from '../../src/game/judge';
import { ScoreKeeper } from '../../src/game/score';

export const CHUNK = 128; // столько отсчётов за раз отдаёт AudioWorklet

export interface ChordPlayOptions {
  level?: LevelName;
  cfg?: Partial<GameConfig>;
  /** Поправка калибровки, мс (вычитается из времени каждой атаки). */
  offsetMs?: number;
  /** Где в записи ноль чарта, сек. */
  zero?: number;
  /** С какой секунды записи судья начинает слушать (до этого ноты идут в before). */
  from?: number;
  stream?: Partial<NoteStreamOptions>;
  judge?: Partial<JudgeOptions>;
}
export interface ChordPlayRun {
  judgments: Judgment[];
  results: (Judgment | undefined)[];
  notes: NoteEvent[];
  /** Ноты до from (время — по записи): по ним считается калибровка в сквозном прогоне одного файла. */
  before: NoteEvent[];
  /** Все события проверки аккорда (время — по записи). */
  chords: ChordHeard[];
  keeper: ScoreKeeper;
  judge: HitJudge;
  /** Задержка «атака → решение по аккорду» у попаданий, мс. */
  latencyMs: number[];
  /** Сколько мс работы уходит на один кусок в 128 отсчётов: в среднем и в худшем случае. */
  msPerChunk: { avg: number; worst: number };
  setOffset(ms: number): void;
}

export function playChords(x: Float32Array, sr: number, events: ChartEvent[], o: ChordPlayOptions = {}, onFrom?: (run: ChordPlayRun) => void): ChordPlayRun {
  const cfg: GameConfig = { ...DEFAULT_CONFIG, ...o.cfg, ...(o.level ? { chordLevel: o.level } : null) };
  const zero = o.zero ?? 0, from = o.from ?? -Infinity;
  let offset = (o.offsetMs ?? 0) / 1000;
  const judge = new HitJudge(events, cfg, o.judge);
  const keeper = new ScoreKeeper();
  const songTime = (t: number) => t - zero - offset;
  const run: ChordPlayRun = {
    judgments: [], results: judge.results, notes: [], before: [], chords: [], keeper, judge, latencyMs: [],
    msPerChunk: { avg: 0, worst: 0 }, setOffset: (ms) => { offset = ms / 1000; },
  };
  const take = (j: Judgment) => { run.judgments.push(j); keeper.apply(j); };
  const ns = new NoteStream(sr, {
    ...o.stream,
    expect: (t: number) => (t >= from ? judge.expected(songTime(t)) : null),
    expectChords: (t: number) => (t >= from ? judge.expectedChords(songTime(t)) : null),
  });
  let started = from === -Infinity;
  const handlers = {
    onNote: (e: NoteEvent) => {
      run.notes.push(e);
      if (e.time < from) { run.before.push(e); return; }
      const j = judge.onNote({ ...e, time: songTime(e.time) });
      if (j) take(j);
    },
    onChord: (e: ChordHeard) => {
      run.chords.push(e);
      if (e.time < from) return;
      const j = judge.onChord({ ...e, time: songTime(e.time) });
      if (!j) return;
      take(j);
      if (j.hit) run.latencyMs.push((e.confirmedAt - e.time) * 1000);
    },
  };
  const t0 = performance.now();
  let worst = 0;
  for (let i = 0; i < x.length; i += CHUNK) {
    const end = Math.min(x.length, i + CHUNK);
    const t = performance.now();
    ns.push(x.subarray(i, end), handlers);
    const now = end / sr;
    if (!started && now >= from) { started = true; onFrom?.(run); }
    if (started) for (const j of judge.tick(songTime(now))) take(j);
    const dt = performance.now() - t;
    if (dt > worst) worst = dt;
  }
  run.msPerChunk = { avg: (performance.now() - t0) / Math.ceil(x.length / CHUNK), worst };
  for (const j of judge.finish(songTime(x.length / sr))) take(j);
  return run;
}
