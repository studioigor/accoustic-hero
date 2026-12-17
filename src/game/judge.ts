// Судья попаданий. Чистый TS без DOM и без звука: на входе — чарт и события нот, на выходе — решения.
//
// Основные правила подсчёта попаданий.
//   • «не распознаём, а проверяем» — судья знает, какая нота должна звучать сейчас, и ищет во входе именно её:
//     каждую сыгранную ноту он сверяет с ожидаемыми рядом событиями чарта, а потоку нот через expected()
//     подсказывает, что проверять в сомнительном случае (NoteStream, опция expect);
//   • «момент попадания — по атаке» — сравнивается время АТАКИ (NoteEvent.time), а не момент, когда детектор
//     понял ноту (он приходит на 25–60 мс позже);
//   • «проверяем высоту, а не струну и лад» — сверяется только высота: midi + центы.
//
// Попадание = атака в окне ±hitWindowMs от времени ноты в чарте и высота в пределах ±pitchToleranceCents.
// Оба допуска задаёт GameConfig.
//
// Время везде ПЕСЕННОЕ: секунды от нуля чарта. Поправку калибровки вычитает вызывающий:
//   songTime = ctxTime − songZero − inputOffsetMs / 1000
// (и для событий нот, и для tick — на одной шкале).
//
// Как выносится решение:
//   • правильная нота в окне — попадание сразу (perfect ближе perfectWindowMs, иначе good);
//   • чужая нота в окне — запоминается, но ноту чарта не закрывает: если до конца окна прозвучит и правильная,
//     будет попадание (лишний призвук перед щипком не должен отнимать ноту). Не прозвучит — «не та нота»;
//   • окно прошло, а правильной ноты не было — промах. Окно закрывает tick() с запасом settleMs: событие ноты
//     приходит позже самой атаки (задержка детектора), и атака на +95 мс станет известна только к +130 мс.
//
// Аккордом считается событие из двух и более нот. Для него применяется правило
// «N нот из M». После каждого удара поток сообщает, какие ноты ожидаемого аккорда обнаружены в звуке
// (NoteStream, опция expectChords → событие onChord), судья считает найденные. Попадание = удар в окне
// ±hitWindowMs и найдено не меньше chordNeed(M, уровень) нот. Меньше — «не тот аккорд: нашёл 2 из 6: нет …».
// Направление удара (вниз или вверх) не проверяется. Одиночные ноты аккорду не засчитываются: одна нота — это
// «нашёл 1 из 6». Каждый удар засчитывается только одному событию чарта.

import type { ChartEvent, LevelName } from './chart';
import { chordNeed } from './chords';
import type { GameConfig } from './config';
import { noteName } from './music';

export type Grade = 'perfect' | 'good' | 'miss' | 'wrong';

export interface Judgment {
  /** Номер события в чарте. */
  index: number;
  event: ChartEvent;
  /** perfect / good — попал; miss — в окне не сыграно; wrong — в окне сыграна не та нота. */
  grade: Grade;
  hit: boolean;
  /**
   * Атака минус время ноты, мс (+ — поздно), уже с поправкой калибровки. У попадания и «не той ноты» — их атака;
   * у промаха — атака правильной ноты мимо окна («поздно на 180 мс»), если такая была, иначе null.
   */
  deltaMs: number | null;
  /** Насколько сыгранная нота отличалась от ожидаемой, центы (у «не той ноты» — сотни). */
  cents: number | null;
  playedMidi: number | null;
  /** Песенное время, когда вынесено решение, сек. */
  at: number;
  /** Простыми словами: «не та нота: D3 вместо E3», «поздно на 180 мс», «не сыграна». У попадания — «рано/поздно на N мс» или нет. */
  why?: string;
  /** Нота пришла «без атаки» (легато): её время — оценка. */
  soft?: boolean;
  /**
   * Только у события-аккорда (две и больше нот), по которому был хоть один удар: сколько нот надо было
   * найти (need) из скольких (of), какие нашлись и каких нет (MIDI). У промаха «не сыгран» поля нет.
   */
  chord?: { need: number; of: number; found: number[]; missing: number[] };
}

/** Событие ноты для судьи: подходит NoteEvent из потока нот, если time уже песенное. */
export interface PlayedNote {
  /** Момент атаки, ПЕСЕННОЕ время, сек. */
  time: number;
  midi: number;
  /** Отклонение от midi, центы. */
  cents: number;
  confidence: number;
  soft?: boolean;
}

/**
 * Удар, проверенный на аккорд, для судьи: подходит ChordHeard из потока нот, если time уже песенное.
 * expected — какой аккорд проверяли (ноты MIDI, как их дал expectedChords()), found — какие из них нашлись в звуке.
 */
export interface PlayedChord {
  /** Момент атаки, ПЕСЕННОЕ время, сек. */
  time: number;
  expected: readonly number[];
  found: readonly number[];
  missing?: readonly number[];
  /** Время удара — оценка (тихий удар поверх звенящего аккорда). */
  soft?: boolean;
}

export interface JudgeOptions {
  /** «Perfect» — атака ближе этого к ноте, мс. По умолчанию — cfg.perfectWindowMs или 35. */
  perfectWindowMs: number;
  /**
   * Сколько мс после конца окна ждать, прежде чем объявить промах: событие ноты приходит позже своей атаки
   * (обычно на 25–60 мс, нота без атаки — на 100–180 мс).
   */
  settleMs: number;
  /** Чужая нота в окне сразу закрывает ноту чарта как «не та нота» (по умолчанию нет — ждём конца окна). */
  wrongEndsNote: boolean;
  /** Правильная нота мимо окна, но не дальше этого от ноты чарта, мс — в промахе будет «рано/поздно на N мс». */
  nearMissMs: number;
  /** Ноты с уверенностью ниже этой судья не слушает. */
  minConfidence: number;
  /**
   * То же, что settleMs, но для аккордов: ответ «какие ноты аккорда есть в звуке» приходит позже —
   * через 170–180 мс после удара (проверке нужен кусок звука после того, как отзвучали все струны удара).
   */
  chordSettleMs: number;
  /**
   * Как судить событие из нескольких нот: 'check' — проверкой аккорда «N из M» (onChord), одиночные ноты
   * ему не засчитываются; 'any-note' — достаточно любой одной ноты события (onNote).
   */
  chords: 'check' | 'any-note';
}

export const JUDGE_DEFAULTS: JudgeOptions = {
  perfectWindowMs: 35,
  settleMs: 150,
  wrongEndsNote: false,
  nearMissMs: 300,
  minConfidence: 0,
  chordSettleMs: 230,
  chords: 'check',
};

export type JudgeConfig = Pick<GameConfig, 'hitWindowMs' | 'pitchToleranceCents'> & Partial<Pick<GameConfig, 'perfectWindowMs' | 'chordLevel'>>;

interface Attempt { midi: number; cents: number; deltaMs: number; time: number; soft: boolean }
/** Удар по аккорду, которому не хватило нот (или который пришёл мимо окна). */
interface ChordAttempt { found: number[]; missing: number[]; deltaMs: number; time: number; soft: boolean }

/** Один и тот же набор нот (порядок не важен). */
function sameNotes(ev: ChartEvent, expected: readonly number[]): boolean {
  if (ev.notes.length !== expected.length) return false;
  for (const n of ev.notes) if (!expected.includes(n.midi)) return false;
  return true;
}

const ms = (v: number) => Math.round(Math.abs(v));
/** Запас на округление: нота ровно на краю окна (1,9 с при ноте на 2,0 и окне 100 мс) — ещё в окне. */
const EPS = 1e-9;

export class HitJudge {
  readonly events: ChartEvent[];
  readonly hitWindowMs: number;
  readonly pitchToleranceCents: number;
  readonly opts: JudgeOptions;
  /** Решение по каждому событию чарта (undefined — ещё не вынесено). */
  readonly results: (Judgment | undefined)[];
  /** Сколько нот сыграно мимо всех окон (лишние). Очков не отнимают. */
  strays = 0;
  /** Уровень строгости аккордов (N из M — chordNeed). Можно менять на ходу. */
  chordLevel: LevelName;

  private readonly wrong: (Attempt | undefined)[];
  private readonly wrongChord: (ChordAttempt | undefined)[];
  /** Удары по аккорду, которым хватило нот, но мимо окна: по ним промах объясняется как «рано/поздно». */
  private readonly looseChords: (ChordAttempt & { expected: readonly number[] })[] = [];
  /** Удары, про которые поток нот уже спросил «что ждём?», а ответ проверки ещё не пришёл (песенное время атаки). */
  private readonly askedAttacks: number[] = [];
  /** Удары, уже засчитанные какому-то событию (время атаки): второй раз тот же удар не засчитывается. */
  private readonly usedAttacks: number[] = [];
  /** Правильные по высоте ноты, которые не попали ни в одно окно: по ним промах объясняется как «рано/поздно». */
  private readonly loose: Attempt[] = [];
  private cursor = 0; // первое событие без решения
  private judged = 0;

  constructor(events: ChartEvent[], cfg: JudgeConfig, opts: Partial<JudgeOptions> = {}) {
    this.events = events;
    this.hitWindowMs = cfg.hitWindowMs;
    this.pitchToleranceCents = cfg.pitchToleranceCents;
    this.opts = { ...JUDGE_DEFAULTS, ...(cfg.perfectWindowMs != null ? { perfectWindowMs: cfg.perfectWindowMs } : null), ...opts };
    this.results = new Array(events.length).fill(undefined);
    this.wrong = new Array(events.length).fill(undefined);
    this.wrongChord = new Array(events.length).fill(undefined);
    this.chordLevel = cfg.chordLevel ?? 'medium';
  }

  /** Событие судится как аккорд (проверкой «N из M»), а не как одиночная нота. */
  /**
   * Одиночная нота С ИМЕНЕМ аккорда — это то, что осталось от аккорда на лёгком уровне (импорт заменяет аккорд
   * басовой нотой, а имя оставляет). Она тоже судится проверкой «есть ли эта нота в звуке после удара» (аккорд из
   * одной ноты, 1 из 1): засчитывается и одна басовая нота, и полный удар по всем струнам — нужная нота в нём звучит.
   * Трекер высоты на полном аккорде эту ноту не называет. Ноты мелодии (без имени) судятся как раньше — по высоте.
   */
  isChord(ev: ChartEvent): boolean { return this.opts.chords === 'check' && (ev.notes.length > 1 || (ev.notes.length === 1 && !!ev.name)); }
  /** Сколько нот аккорда надо найти на текущем уровне. */
  needFor(ev: ChartEvent): number { return chordNeed(ev.notes.length, this.chordLevel); }

  /** По всем событиям чарта вынесено решение. */
  get done(): boolean { return this.judged >= this.events.length; }
  /** Сколько решений уже вынесено. */
  get judgedCount(): number { return this.judged; }

  /** Начать заново с тем же чартом. */
  reset(): void {
    this.results.fill(undefined); this.wrong.fill(undefined); this.wrongChord.fill(undefined);
    this.loose.length = 0; this.looseChords.length = 0; this.usedAttacks.length = 0; this.askedAttacks.length = 0;
    this.cursor = 0; this.judged = 0; this.strays = 0;
  }

  /**
   * Какие ноты (MIDI) судья ждёт рядом с моментом songTime: события без решения не дальше окна попадания плюс
   * marginMs. Это подсказка потоку нот — опция NoteStream `expect` («не распознаём, а проверяем»).
   * По умолчанию запас такой, чтобы подсказка покрывала и «рано/поздно на N мс» (±nearMissMs): тогда судья может
   * объяснить промах. На попадания запас не влияет — окно судья проверяет сам.
   */
  expected(songTime: number, marginMs = Math.max(0, this.opts.nearMissMs - this.hitWindowMs)): number[] {
    const w = (this.hitWindowMs + marginMs) / 1000 + EPS, out: number[] = [];
    for (let i = this.cursor; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.t - songTime > w) break;
      if (this.results[i] || songTime - ev.t > w || this.isChord(ev)) continue;
      for (const n of ev.notes) if (!out.includes(n.midi)) out.push(n.midi);
    }
    return out;
  }

  /**
   * Какие АККОРДЫ судья ждёт рядом с моментом songTime: события из двух и больше нот без решения не дальше
   * окна попадания плюс marginMs. Каждый аккорд — свой список нот (MIDI); одинаковые подряд (бой одним аккордом)
   * даются один раз; ближайший по времени — первым. Это подсказка потоку нот — опция NoteStream `expectChords`.
   *
   * Поток спрашивает это один раз на каждый удар, в момент удара. Поэтому вопрос — ещё и весть «рядом был удар,
   * ответ проверки придёт через ~170 мс»: судья запоминает его и не объявляет соседним аккордам промах, пока ответ
   * не пришёл (или не вышло chordSettleMs). Иначе удар, опоздавший на 170 мс, превращался бы в «не сыгран»
   * вместо «поздно на 170 мс».
   */
  expectedChords(songTime: number, marginMs = Math.max(0, this.opts.nearMissMs - this.hitWindowMs)): number[][] {
    const w = (this.hitWindowMs + marginMs) / 1000 + EPS;
    const found: { notes: number[]; d: number }[] = [];
    for (let i = this.cursor; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.t - songTime > w) break;
      if (this.results[i] || songTime - ev.t > w || !this.isChord(ev)) continue;
      const d = Math.abs(ev.t - songTime);
      const same = found.find((f) => sameNotes(ev, f.notes));
      if (same) { if (d < same.d) same.d = d; } else found.push({ notes: ev.notes.map((n) => n.midi), d });
    }
    if (found.length) {
      this.askedAttacks.push(songTime);
      if (this.askedAttacks.length > 8) this.askedAttacks.shift();
    }
    return found.sort((a, b) => a.d - b.d).map((f) => f.notes);
  }

  /**
   * Сыграна нота (e.time — песенное время атаки). Возвращает решение, если нота закрыла событие чарта:
   * попадание или (с wrongEndsNote) «не та нота». Иначе null — решение придёт из tick().
   */
  onNote(e: PlayedNote): Judgment | null {
    if (e.confidence < this.opts.minConfidence) return null;
    const w = this.hitWindowMs / 1000 + EPS, played = e.midi + e.cents / 100;
    let hit = -1, hitCents = 0, near = -1, overChord = false;
    for (let i = this.cursor; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.t - e.time > w) break;
      if (this.results[i]) continue;
      const d = Math.abs(e.time - ev.t);
      if (d > w) continue;
      // аккорд судит onChord: одиночная нота — это в лучшем случае «нашёл 1 из 6», и скажет об этом проверка аккорда
      if (this.isChord(ev)) { overChord = true; continue; }
      if (near < 0 || d < Math.abs(e.time - this.events[near].t)) near = i;
      // высота: ближайшая из нот события (у одиночной ноты она одна; аккорды «N из M»)
      let best = Infinity;
      for (const n of ev.notes) { const c = (played - n.midi) * 100; if (Math.abs(c) < Math.abs(best)) best = c; }
      if (Math.abs(best) <= this.pitchToleranceCents && (hit < 0 || d < Math.abs(e.time - this.events[hit].t))) { hit = i; hitCents = best; }
    }
    const soft = !!e.soft;
    if (hit >= 0) {
      const ev = this.events[hit], deltaMs = (e.time - ev.t) * 1000;
      const perfect = Math.abs(deltaMs) <= this.opts.perfectWindowMs;
      return this.decide(hit, {
        grade: perfect ? 'perfect' : 'good', hit: true, deltaMs, cents: hitCents, playedMidi: e.midi, at: e.time,
        ...(perfect ? null : { why: `${deltaMs > 0 ? 'поздно' : 'рано'} на ${ms(deltaMs)} мс` }),
        ...(soft ? { soft } : null),
      });
    }
    if (near >= 0) {
      // чужая нота в окне: запоминаем ближайшую к ноте чарта
      const ev = this.events[near], deltaMs = (e.time - ev.t) * 1000;
      const prev = this.wrong[near];
      if (!prev || Math.abs(deltaMs) < Math.abs(prev.deltaMs)) this.wrong[near] = { midi: e.midi, cents: e.cents, deltaMs, time: e.time, soft };
      if (this.opts.wrongEndsNote) return this.close(near, e.time);
      return null;
    }
    // нота, которую детектор расслышал в ударе по аккорду, — не лишняя: это часть удара
    if (overChord || this.insideChordWindow(e.time)) return null;
    // мимо всех окон: лишняя нота. Запомним — вдруг это правильная нота, сыгранная слишком рано или поздно.
    this.strays++;
    this.loose.push({ midi: e.midi, cents: e.cents, deltaMs: 0, time: e.time, soft });
    if (this.loose.length > 32) this.loose.shift();
    return null;
  }

  /**
   * Закрыть окна, которые прошли: вернуть промахи и «не те ноты». songTime — песенное «сейчас» (с той же поправкой
   * калибровки, что и у нот). Звать каждый кадр.
   */
  tick(songTime: number): Judgment[] {
    const out: Judgment[] = [];
    const note = (this.hitWindowMs + this.opts.settleMs) / 1000 + EPS;
    const chord = (this.hitWindowMs + Math.max(this.opts.settleMs, this.opts.chordSettleMs)) / 1000 + EPS;
    const least = Math.min(note, chord);
    const near = this.opts.nearMissMs / 1000 + EPS, wait = this.opts.chordSettleMs / 1000;
    for (let i = this.cursor; i < this.events.length; i++) {
      const ev = this.events[i], age = songTime - ev.t;
      if (age <= least) break; // события идут по времени: дальше окна ещё открыты
      if (this.results[i] || age <= (this.isChord(ev) ? chord : note)) continue;
      // рядом с аккордом был удар, а ответ проверки по нему ещё в пути — подождём его
      if (this.isChord(ev) && this.askedAttacks.some((t) => Math.abs(t - ev.t) <= near && songTime - t <= wait)) continue;
      out.push(this.close(i, songTime));
    }
    // удары, по которым ответ уже не придёт
    while (this.askedAttacks.length && songTime - this.askedAttacks[0] > wait) this.askedAttacks.shift();
    return out;
  }

  /**
   * Удар проверен на аккорд (e.time — песенное время атаки; e.expected — какой аккорд проверяли).
   * Возвращает решение, если удар закрыл событие чарта: попадание или (с wrongEndsNote) «не тот аккорд».
   * Иначе null — решение придёт из tick(). Поток нот присылает по событию на каждого кандидата из expectedChords().
   */
  onChord(e: PlayedChord): Judgment | null {
    const w = this.hitWindowMs / 1000 + EPS, near = Math.max(w, this.opts.nearMissMs / 1000);
    // ответ по этому удару пришёл (если кандидатов несколько, остальные ответы приходят в том же вызове потока)
    for (let k = this.askedAttacks.length - 1; k >= 0; k--) if (Math.abs(this.askedAttacks[k] - e.time) < 0.005) this.askedAttacks.splice(k, 1);
    let at = -1, out = -1;
    for (let i = this.cursor; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.t - e.time > near) break;
      if (this.results[i] || !this.isChord(ev) || !sameNotes(ev, e.expected)) continue;
      const d = Math.abs(e.time - ev.t);
      if (d <= w) { if (at < 0 || d < Math.abs(e.time - this.events[at].t)) at = i; }
      else if (d <= near && (out < 0 || d < Math.abs(e.time - this.events[out].t))) out = i;
    }
    const soft = !!e.soft;
    const found = [...e.found], missing = e.missing ? [...e.missing] : e.expected.filter((m) => !e.found.includes(m));
    if (at < 0) {
      // мимо окна: если нот хватило бы — запомним, промах объяснится как «рано/поздно на N мс»
      if (out >= 0 && found.length >= this.needFor(this.events[out])) {
        this.looseChords.push({ expected: e.expected, found, missing, deltaMs: 0, time: e.time, soft });
        if (this.looseChords.length > 16) this.looseChords.shift();
      }
      return null;
    }
    const ev = this.events[at], deltaMs = (e.time - ev.t) * 1000, need = this.needFor(ev);
    // один удар — одному событию: если этот удар уже засчитан другому аккорду, второй раз не считается
    if (this.usedAttacks.some((t) => Math.abs(t - e.time) < 1e-4)) return null;
    if (found.length >= need) {
      this.usedAttacks.push(e.time);
      if (this.usedAttacks.length > 8) this.usedAttacks.shift();
      const perfect = Math.abs(deltaMs) <= this.opts.perfectWindowMs;
      return this.decide(at, {
        grade: perfect ? 'perfect' : 'good', hit: true, deltaMs, cents: null, playedMidi: null, at: e.time,
        chord: { need, of: ev.notes.length, found, missing },
        ...(perfect ? null : { why: `${deltaMs > 0 ? 'поздно' : 'рано'} на ${ms(deltaMs)} мс` }),
        ...(soft ? { soft } : null),
      });
    }
    // нот не хватило: запоминаем лучшую попытку (больше найдено; при равенстве — ближе ко времени аккорда)
    const prev = this.wrongChord[at];
    if (!prev || found.length > prev.found.length || (found.length === prev.found.length && Math.abs(deltaMs) < Math.abs(prev.deltaMs))) {
      this.wrongChord[at] = { found, missing, deltaMs, time: e.time, soft };
    }
    if (this.opts.wrongEndsNote) return this.close(at, e.time);
    return null;
  }

  /** Момент попадает в окно какого-нибудь события-аккорда (в том числе уже оценённого). */
  private insideChordWindow(t: number): boolean {
    if (this.opts.chords !== 'check') return false;
    const w = this.hitWindowMs / 1000 + EPS;
    for (let i = Math.max(0, this.cursor - 6); i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.t - t > w) break;
      if (this.isChord(ev) && Math.abs(t - ev.t) <= w) return true;
    }
    return false;
  }

  /** Закрыть всё, что осталось (песня кончилась или игрок вышел). */
  finish(songTime: number): Judgment[] {
    const out: Judgment[] = [];
    for (let i = this.cursor; i < this.events.length; i++) if (!this.results[i]) out.push(this.close(i, songTime));
    return out;
  }

  /** Окно события прошло без попадания: «не та нота» или промах. */
  private close(i: number, at: number): Judgment {
    const ev = this.events[i], w = this.wrong[i];
    const want = ev.notes.map((n) => noteName(n.midi)).join('+');
    if (this.isChord(ev)) return this.closeChord(i, at);
    if (w) {
      const played = w.midi + w.cents / 100;
      let best = Infinity;
      for (const n of ev.notes) { const c = (played - n.midi) * 100; if (Math.abs(c) < Math.abs(best)) best = c; }
      // та же нота по имени, но мимо по центам — это «не строит», а не «не та нота»
      const sameName = ev.notes.some((n) => n.midi === w.midi);
      const why = sameName ? `не строит: ${noteName(w.midi)} ${best > 0 ? 'выше' : 'ниже'} на ${ms(best)} центов` : `не та нота: ${noteName(w.midi)} вместо ${want}`;
      return this.decide(i, { grade: 'wrong', hit: false, deltaMs: w.deltaMs, cents: best, playedMidi: w.midi, at, why, ...(w.soft ? { soft: true } : null) });
    }
    // правильная нота была, но мимо окна?
    const near = this.opts.nearMissMs / 1000;
    let late: Attempt | undefined, lateD = Infinity;
    for (const l of this.loose) {
      const d = l.time - ev.t;
      if (Math.abs(d) > near || Math.abs(d) >= Math.abs(lateD)) continue;
      const played = l.midi + l.cents / 100;
      if (ev.notes.some((n) => Math.abs(played - n.midi) * 100 <= this.pitchToleranceCents)) { late = l; lateD = d; }
    }
    if (late) {
      const deltaMs = lateD * 1000;
      this.loose.splice(this.loose.indexOf(late), 1); // одна нота объясняет один промах
      return this.decide(i, { grade: 'miss', hit: false, deltaMs, cents: null, playedMidi: late.midi, at, why: `${deltaMs > 0 ? 'поздно' : 'рано'} на ${ms(deltaMs)} мс` });
    }
    return this.decide(i, { grade: 'miss', hit: false, deltaMs: null, cents: null, playedMidi: null, at, why: 'не сыграна' });
  }

  /** Окно аккорда прошло без попадания: «не тот аккорд» (был удар, но нот не хватило) или промах. */
  private closeChord(i: number, at: number): Judgment {
    const ev = this.events[i], need = this.needFor(ev), of = ev.notes.length;
    const w = this.wrongChord[i];
    if (w) {
      const lost = w.missing.map((m) => noteName(m)).join(', ');
      return this.decide(i, {
        grade: 'wrong', hit: false, deltaMs: w.deltaMs, cents: null, playedMidi: null, at,
        why: `нашёл ${w.found.length} из ${of}: нет ${lost}`,
        chord: { need, of, found: w.found, missing: w.missing },
        ...(w.soft ? { soft: true } : null),
      });
    }
    // аккорд был сыгран правильно, но мимо окна?
    const near = this.opts.nearMissMs / 1000;
    let late: (typeof this.looseChords)[number] | undefined, lateD = Infinity;
    for (const l of this.looseChords) {
      const d = l.time - ev.t;
      if (Math.abs(d) > near || Math.abs(d) >= Math.abs(lateD) || !sameNotes(ev, l.expected)) continue;
      late = l; lateD = d;
    }
    if (late) {
      const deltaMs = lateD * 1000;
      this.looseChords.splice(this.looseChords.indexOf(late), 1); // один удар объясняет один промах
      return this.decide(i, {
        grade: 'miss', hit: false, deltaMs, cents: null, playedMidi: null, at, why: `${deltaMs > 0 ? 'поздно' : 'рано'} на ${ms(deltaMs)} мс`,
        chord: { need, of, found: late.found, missing: late.missing },
      });
    }
    return this.decide(i, { grade: 'miss', hit: false, deltaMs: null, cents: null, playedMidi: null, at, why: 'не сыгран' });
  }

  private decide(i: number, j: Omit<Judgment, 'index' | 'event'>): Judgment {
    const full: Judgment = { index: i, event: this.events[i], ...j };
    this.results[i] = full;
    this.judged++;
    while (this.cursor < this.events.length && this.results[this.cursor]) this.cursor++;
    return full;
  }
}
