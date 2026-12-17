// Поток нот в реальном времени: отсчёты с микрофона → события «сыграна нота» { midi, time, confidence }.
// Чистый TS без DOM: работает и в браузере (note-input.ts), и в node-тестах.
//
// Устройство:
//   1) onset.ts ловит атаку и считает её точное время (доли мс) — это и есть time события.
//   2) Сразу после атаки высота подтверждается по РАСТУЩЕМУ окну: окно начинается у атаки и удлиняется каждые
//      128 отсчётов (~3 мс). Тюнеру нужно окно 64 мс; здесь ответ даётся, как только в окно влезло
//      2,2 периода нижних нот или 4,3 периода остальных (нижней ми это ~27 мс, первой струне — 13 мс).
//   3) Высоту считают три полосы (вся / без гула корпуса / только обертоны) и голосуют: сразу после щипка
//      корпус гитары гудит на ~100 и ~200 Гц, и «в лоб» D4 читается как G2. Обертоны гула не содержат.
//   4) Стук по корпусу — «чистый» низкий тон без обертонов, который гаснет на порядок быстрее струны:
//      такого кандидата придерживаем, пока не станет видно затухание, и не пускаем.
//   5) Та же нота ещё раз — событие, только если струну действительно дёрнули заново (звук после атаки
//      не продолжает прежний «в фазе»): стук или шорох пальцев поверх звенящей ноты второго события не дают.
//   6) Нота без атаки (легато) — запасной путь: трекер тюнера показал новую ноту, а события о ней не было.
//      Такое событие помечено soft и приходит позже (~100 мс), его время — оценка.
//   7) Игра может сообщить, какие ноты сейчас ожидаются
//      (опция expect), и тогда в сомнительном случае поток проверяет именно их. Сомнительный случай — новая нота
//      поверх ещё звенящей прежней: звуки складываются, и «в лоб» G3 поверх E3 читается как G2, а A2 поверх G2 —
//      как «между G2 и A2». Тогда из звука после атаки вычитается то, что звучало до неё (он же, сдвинутый на
//      период прежней ноты): остаётся только новое, и ожидаемая нота ищется уже в остатке. Проверка работает
//      в обе стороны — остаток может и подтвердить ожидаемую ноту, и опровергнуть её (ждали G2, сыграли G3).
//      Без expect поток определяет ноты только по входному сигналу.
//
//   8) Для игры боем можно указать ожидаемые аккорды (опция
//      expectChords — список кандидатов, у каждого свой набор нот). Тогда каждый удар по струнам проверяется
//      отдельно от разбора одиночных нот: удар ловит strum-flux.ts (он видит и удар поверх ещё звенящего аккорда,
//      который детектор громкости не замечает), а кусок звука после удара отдаётся chord-check.ts — «есть ли
//      в нём ноты этого аккорда». Ответ — событие onChord, по одному на каждого кандидата.
//      Без expectChords детектор ударов и проверка аккордов отключены.
//
// Время везде — в секундах от начала потока (в браузере note-input.ts переводит в часы AudioContext).

import { centsOff, freqToMidi, noteName } from '../game/music';
import { ONSET_BANDS, ONSET_DEFAULTS, OnsetDetector, type Onset, type OnsetOptions } from './onset';
import { NsdfAnalyzer, PitchTracker, type TrackerOptions, type TunerReading } from './pitch';
import { ChordChecker, type ChordCheckOptions } from './chord-check';
import { StrumFlux, type StrumFluxOptions, type StrumOnset } from './strum-flux';

// ───────────────────────────── события ─────────────────────────────

export interface NoteEvent {
  /** Нота (MIDI). */
  midi: number;
  /** Её имя: «G2». */
  name: string;
  /** Момент АТАКИ, сек от начала потока (в браузере — по часам AudioContext). */
  time: number;
  /** Уверенность 0…1: чёткость периода × сколько полос согласны. */
  confidence: number;
  /** Измеренная частота, Гц… */
  hz: number;
  /** …и её отклонение от midi в центах. */
  cents: number;
  /** Громкость сразу после атаки, RMS 0…1 (в полосе до 2 кГц). */
  rms: number;
  /** Когда событие выдано (time + задержка детектора), сек. */
  confirmedAt: number;
  /** Сила атаки, дБ (на сколько выросла энергия). */
  strength: number;
  /** Чёткость периода лучшей полосы, 0…1. */
  clarity: number;
  /** Сколько полос из трёх назвали эту ноту. */
  bands: number;
  /**
   * Нота без атаки: высота сменилась, а щипка не было (легато — хаммер, пулл-офф, слайд — или очень мягкий щипок
   * поверх звенящей ноты). Её нашёл трекер тюнера, поэтому time — оценка (±20 мс), а confirmedAt позже обычного.
   */
  soft: boolean;
  /** Нота совпала с одной из ожидаемых игрой (опция expect). Без expect поля нет. */
  expected?: boolean;
  /**
   * Ожидаемую ноту подтвердили «проверкой, а не распознаванием» — её период нашёлся в звуке после атаки
   * за вычетом прежней, ещё звеневшей ноты (обычный разбор её не назвал или назвал другую).
   */
  verified?: boolean;
}

/**
 * Удар по струнам проверен на аккорд, который ждёт игра: какие его ноты есть в звуке сразу после удара.
 * Это не «распознан аккорд», а ответ на вопрос «есть ли в звуке вот эти ноты» — по одному событию на каждого
 * кандидата из expectChords.
 */
export interface ChordHeard {
  /** Момент АТАКИ (начало удара), сек от начала потока (в браузере — по часам AudioContext). */
  time: number;
  /** Когда проверка закончена и событие выдано, сек. */
  confirmedAt: number;
  /** Какой аккорд проверяли: ноты (MIDI), как их дала игра. */
  expected: number[];
  /** Какие из них нашлись в звуке… */
  found: number[];
  /** …и каких нет. */
  missing: number[];
  /** Оценка каждой ноты 0…1 в порядке expected (для картинки: насколько уверенно нота слышна). */
  scores: { midi: number; score: number }[];
  /**
   * Сила удара, дБ: на сколько выросла энергия (как у NoteEvent). Если детектор громкости удар не заметил
   * (тихий удар поверх звенящего аккорда) — оценка по росту спектра, обычно 1–5 дБ.
   */
  strength: number;
  /** Средний рост спектра на ударе, дБ (strum-flux.ts): тихий удар поверх звенящего аккорда — 0,3…2, удар из тишины — 8…20. */
  flux: number;
  /** Громкость разобранного куска, RMS 0…1 (в полосе до 2 кГц). */
  rms: number;
  /** Какой кусок звука после атаки разобран: от скольки и до скольки мс. */
  fromMs: number;
  toMs: number;
  /** Номер кандидата и сколько их было у этого удара (expectChords мог назвать несколько аккордов). */
  candidate: number;
  candidates: number;
  /** Время удара — оценка по росту спектра (± несколько мс): детектор громкости этот удар не заметил. */
  soft: boolean;
}

export type AttackRejection = 'knock' | 'noise' | 'quiet' | 'no-pitch';

export interface AttackEvent {
  /** Момент атаки, сек. */
  time: number;
  /** Сила, дБ: на сколько выросла энергия. */
  strength: number;
  /** Стала ли атака нотой. */
  accepted: boolean;
  /** Почему нет: стук (быстро погас), шум (нет периода), тихо, высота не определилась. */
  reason?: AttackRejection;
  /** Когда решение принято, сек. */
  decidedAt: number;
  /** Громкость сразу после атаки, RMS 0…1. */
  rms: number;
  /** Для принятой — нота. */
  midi?: number;
}

/** Кадр для графика «что слышит детектор», ~90 раз в секунду. */
export interface NoteStreamFrame {
  /** Конец кадра, сек. */
  time: number;
  /** Громкость за кадр, RMS 0…1 (в полосе до 2 кГц). */
  rms: number;
  /** Огибающая атаки: амплитуда «сейчас» в момент самого большого скачка за кадр… */
  onsetEnv: number;
  /** …и порог, который ей надо пересечь, чтобы это стало атакой. onsetEnv > threshold — атака. */
  threshold: number;
  /** Звучащая сейчас нота (от события до затухания) или null. */
  midi: number | null;
  /** Шумовой порог открыт: звук громче пола комнаты. */
  gate: boolean;
  /** Тот же скачок в дБ (порог — opts.riseDb). */
  riseDb: number;
}

/** Что думали полосы на очередном шаге проверки (для отладки и для экрана «под капотом»). */
export interface NoteStreamDebug {
  time: number;
  attackTime: number;
  windowMs: number;
  bands: { midi: number; clarity: number; periods: number; vote: boolean }[];
  note: number | null;
  votes: number;
  decision: 'wait' | 'note' | AttackRejection;
  decayDbPerSec: number;
  purity: number;
  /** Для низких нот: доля энергии ниже 250 Гц (NaN — не проверялась). */
  lowShare: number;
  /** Какие ноты ждёт игра рядом с этой атакой (поля нет — ничего не ждёт). */
  expected?: readonly number[];
  /** На этом шаге ответ взят по звуку за вычетом прежней, ещё звеневшей ноты. */
  verified?: boolean;
  /** Доля энергии, оставшаяся после вычитания прежней ноты (NaN — не считалась). */
  residualShare?: number;
}

export interface NoteStreamHandlers {
  onNote?(e: NoteEvent): void;
  onAttack?(a: AttackEvent): void;
  onFrame?(f: NoteStreamFrame): void;
  onDebug?(d: NoteStreamDebug): void;
  /** Удар проверен на ожидаемый аккорд (только если задана опция expectChords). */
  onChord?(e: ChordHeard): void;
}

// ───────────────────────────── опции ─────────────────────────────

/** Все пороги потока нот — в одном месте (вместе с порогами детектора атаки). */
export interface NoteStreamOptions extends OnsetOptions {
  /**
   * Диапазон поиска высоты, Гц. Низ — как у тюнера (с запасом ниже E2). Верх — 1000 Гц (чуть выше B5, 19-й лад
   * первой струны): чарт выше 12-го лада не раскладывает, а с потолком тюнера (1400 Гц) ноты C5–D5
   * на первой струне иногда читались октавой выше — у яркого щипка вторая гармоника громче основного тона.
   */
  minHz: number;
  maxHz: number;
  /** Порог выбора пика MPM (первый пик NSDF не ниже k × самый высокий). */
  peakThreshold: number;
  /** Шаг проверки высоты после атаки, отсчёты. 128 — столько за раз отдаёт AudioWorklet (2,9 мс). */
  evalStep: number;
  /** Окно начинается через столько мс после атаки: первые миллисекунды — щелчок медиатора, а не струна. */
  skipMs: number;
  /** Самое короткое окно, с которого начинаем пробовать, мс. */
  minWindowMs: number;
  /** Дальше окно не растёт, а едет, мс. */
  maxWindowMs: number;
  /**
   * Сколько периодов ноты должно влезть в окно, чтобы полосе верили. Для нот, у которых «октава ниже» уже вне
   * диапазона гитары (ниже 2 × minHz), хватает 2,2…
   */
  periodsLow: number;
  /** …остальным нужно 4,3: пока в окне нет двух периодов «октавы ниже», нельзя исключить, что нота — она. */
  periodsHigh: number;
  /** Голос полосы считается, если чёткость её периода не ниже этого. */
  clarityVote: number;
  /** Две или три полосы назвали одну ноту: принимаем, если у лучшей чёткость не ниже этого. */
  clarityAgree: number;
  /** Ноту назвала одна полоса: чёткость должна быть не ниже этого (а ниже knockMaxHz одной полосы мало всегда)… */
  claritySolo: number;
  /** …и ни одна другая полоса не называет другую ноту с чёткостью выше этого. */
  clarityBlock: number;
  /** Сколько шагов подряд ответ должен быть одним и тем же. */
  stableTicks: number;
  /** Если за столько мс после атаки высота не подтвердилась — атака отклоняется. */
  confirmMaxMs: number;
  /** Нота тише этого сразу после атаки (RMS 0…1) — «тихо». 0,0015 = −56 дБ. */
  minNoteRms: number;
  /**
   * Порог подстраивается под громкость игры: атака тише недавних нот больше чем на relQuietDb — призвук
   * (шорох пальца перед щипком, отзвук), а не нота. «Недавние» — память о самой громкой ноте, которая
   * забывается со скоростью relForgetDbPerSec.
   */
  relQuietDb: number;
  relForgetDbPerSec: number;
  /**
   * Стук по корпусу — затухающий «тон» 100–200 Гц без обертонов. Кандидат ниже knockMaxHz, у которого почти вся
   * энергия в основном тоне (NSDF на половине периода ниже knockPurity), подозрителен: его принимаем только
   * когда видно, что он не гаснет…
   */
  knockMaxHz: number;
  knockPurity: number;
  /** …быстрее этого, дБ/с (струна гаснет на порядок медленнее стука; порог тот же, что в тюнере)… */
  maxDecayDbPerSec: number;
  /** …на отрезке не короче этого, мс. */
  decaySpanMs: number;
  /** Если громкость за время проверки упала на столько дБ от пика — это стук, дальше не ждём. */
  knockDropDb: number;
  /** После принятой ноты слабые атаки не рассматриваются столько мс (дребезг той же атаки). */
  minGapMs: number;
  /**
   * Нота «продолжается», если звук после атаки совпадает по фазе со звуком до неё (NSDF через границу атаки
   * не ниже continuationClarity) и не стал громче чем в continuationGain раз: струна звенит как звенела,
   * её не дёргали (стук или шорох поверх ноты) — события нет.
   */
  continuationClarity: number;
  continuationGain: number;
  /** Та же нота повторно — не раньше чем через столько мс (быстрее рукой не переиграть, это отзвук). */
  sameNoteGapMs: number;
  /** Переигрывание звучащей ноты: скачок в полосах самой ноты (до 2 кГц) должен быть не меньше этого, дБ. */
  reattackRiseDb: number;
  /** Уточнение частоты события (как в тюнере): ФНЧ на refineHarmonics × f0 — только если в окне не меньше refineMinPeriods периодов. */
  refineHarmonics: number;
  refineMinClarity: number;
  refineMinPeriods: number;
  /** Шумовой порог для кадров: звук должен быть громче этого RMS… */
  gateRms: number;
  /** …и во столько раз (по амплитуде) громче пола комнаты (пол — медленно растущий минимум громкости). */
  gateRatio: number;
  /** Звучащая нота держится в кадрах, пока её подтверждает трекер тюнера; без подтверждения — столько мс. */
  heldMaxMs: number;
  /**
   * Нота ниже lowNoteHz принимается, только если ниже 250 Гц лежит не меньше lowNoteMinShare энергии звука:
   * иначе это не басовая нота, а «общий период» двух звенящих верхних.
   */
  lowNoteHz: number;
  lowNoteMinShare: number;
  /** Выдавать ноты без атаки (легато): трекер тюнера показал новую ноту, а события о ней не было. */
  legato: boolean;
  /** Сколько кадров трекера (по ~11 мс) новая нота должна продержаться, прежде чем станет событием. */
  legatoFrames: number;
  /**
   * На сколько мс первый кадр трекера с новой нотой запаздывает от её начала (окно тюнера 64 мс: новая нота
   * должна занять в нём больше половины). Вычитается при оценке времени ноты без атаки.
   */
  legatoDelayMs: number;
  /** Опции трекера тюнера (он ведёт «звучащую ноту» между событиями). */
  tracker: Partial<TrackerOptions>;
  /**
   * Какие ноты (MIDI) игра ждёт рядом с атакой в момент attackTime
   * (секунды потока; в браузере note-input.ts переводит в часы AudioContext). Пустой список или null — ничего
   * не ждём, высота определяется без подсказок. Спрашивается один раз на атаку.
   */
  expect?: (attackTime: number) => readonly number[] | null | undefined;
  /**
   * Перед атакой ещё звенит прежняя нота, если звук до атаки периодичен с чёткостью не ниже этого
   * (окно ringWindowMs, кончается за 3 мс до атаки). Тогда её можно вычесть: x(t) − x(t − её период).
   */
  ringClarity: number;
  ringWindowMs: number;
  /**
   * Пока игра ждёт ноту, а разбор называет другую, не торопимся столько мс от атаки: за это время проверка
   * ожидаемой ноты успевает набрать свои периоды. «Не та нота» сообщается на ~15 мс позже, зато верная — не теряется.
   */
  expectPatienceMs: number;
  /**
   * Проверке «за вычетом прежней ноты» верим, только если после вычитания осталось не меньше этой доли энергии
   * (полоса «без гула»). Замер на риффе: другая нота — 0,9…2,2; та же нота заново — 0,24.
   */
  combMinShare: number;
  /**
   * Какие аккорды игра ждёт рядом с атакой в момент attackTime (секунды потока; в браузере
   * note-input.ts переводит в часы AudioContext). Каждый кандидат — свой набор нот (MIDI), проверяется отдельно:
   * удары боя идут через треть секунды, окна соседних ударов перекрываются, и ноты разных аккордов в одну кучу
   * не складываются. Пусто или null — аккордов не ждём. Спрашивается один раз на удар.
   */
  expectChords?: (attackTime: number) => readonly (readonly number[])[] | null | undefined;
  /**
   * Кусок звука для проверки аккорда начинается через столько мс после атаки: струны под медиатором звучат
   * не разом, а по очереди (10–15 мс на струну), и пока удар не закончился, в спектре «брызги» от каждой новой струны…
   */
  chordSkipMs: number;
  /** …и длится столько мс. Короче — нижние ноты не отличить от соседних полутонов, длиннее — дольше ждать ответа. */
  chordWindowMs: number;
  /** Если следующий удар пришёл раньше, чем кончился кусок, кусок обрезается; короче этого не разбираем, мс. */
  chordMinWindowMs: number;
  /** Всё, что пришло в течение стольких мс после начала удара, — тот же удар (остальные струны), а не новый. */
  chordStrumMs: number;
  /** Удар детектора громкости считается тем же, что и удар по росту спектра, если он не раньше чем за столько мс до его срабатывания. */
  chordMatchMs: number;
  /** Пороги проверки аккорда (chord-check.ts)… */
  chordCheck: Partial<ChordCheckOptions>;
  /** …и детектора удара боя (strum-flux.ts). */
  strum: Partial<StrumFluxOptions>;
}

export const NOTE_STREAM_DEFAULTS: NoteStreamOptions = {
  ...ONSET_DEFAULTS,
  minHz: 70,
  maxHz: 1000,
  peakThreshold: 0.9,
  evalStep: 128,
  skipMs: 2,
  minWindowMs: 8,
  maxWindowMs: 64,
  periodsLow: 2.2,
  periodsHigh: 4.3,
  clarityVote: 0.5,
  clarityAgree: 0.72,
  claritySolo: 0.9,
  clarityBlock: 0.7,
  stableTicks: 2,
  confirmMaxMs: 100,
  minNoteRms: 0.0015,
  relQuietDb: 18,
  relForgetDbPerSec: 2,
  knockMaxHz: 260,
  knockPurity: -0.85,
  maxDecayDbPerSec: 150,
  decaySpanMs: 15,
  knockDropDb: 10,
  minGapMs: 40,
  sameNoteGapMs: 80,
  reattackRiseDb: 6,
  continuationClarity: 0.5,
  continuationGain: 1.6,
  refineHarmonics: 2.5,
  refineMinClarity: 0.8,
  refineMinPeriods: 6,
  gateRms: 0.001,
  gateRatio: 2,
  heldMaxMs: 250,
  lowNoteHz: 200,
  lowNoteMinShare: 0.08,
  legato: true,
  legatoFrames: 3,
  legatoDelayMs: 70,
  tracker: {},
  ringClarity: 0.8,
  ringWindowMs: 45,
  expectPatienceMs: 50,
  combMinShare: 0.5,
  chordSkipMs: 30,
  chordWindowMs: 140,
  chordMinWindowMs: 60,
  chordStrumMs: 110,
  chordMatchMs: 60,
  chordCheck: {},
  strum: {},
};

// ───────────────────────────── поток ─────────────────────────────

interface Pending {
  onset: Onset;
  /** Последний ответ и сколько шагов подряд он держится. */
  note: number | null;
  run: number;
  /** Пик громкости (энергия, окно 10 мс) с начала атаки. */
  peakPower: number;
  /** Громкость сразу после атаки (энергия). */
  startPower: number;
  bestClarity: number;
  /** Какие ноты игра ждёт рядом с этой атакой (null — никаких). */
  expected: readonly number[] | null;
  /** Период прежней, ещё звенящей ноты, отсчёты (0 — перед атакой ничего не звенело; −1 — ещё не мерили). */
  combLag: number;
}

/** У какой полосы брать частоту события, по убыванию доверия: «без гула», «обертоны», «вся». */
const HZ_BAND_ORDER = [1, 2, 0];

interface Tally {
  /** Полоса с самой чёткой оценкой в победившей группе (−1 — никто не голосовал). */
  best: number;
  /** Полоса, у которой берём частоту. */
  hb: number;
  note: number | null;
  count: number;
  clarity: number;
  /** Чёткость лучшей из несогласных групп. */
  rival: number;
  /** Лучшая чёткость среди всех голосовавших. */
  top: number;
}

interface BandVote { lag: number; midi: number; clarity: number; periods: number; vote: boolean }

/** Удар, который ждёт проверки на аккорд. */
interface ChordPending {
  /** Начало удара, отсчёты от начала потока (дробное). */
  attack: number;
  strength: number;
  flux: number;
  soft: boolean;
  candidates: readonly (readonly number[])[];
  /** Кусок звука для проверки: [from, to) в отсчётах. */
  from: number;
  to: number;
}

export class NoteStream {
  readonly sampleRate: number;
  readonly opts: NoteStreamOptions;
  /** Детектор атаки (и общие буфера звука по полосам). */
  readonly onset: OnsetDetector;
  /** Трекер тюнера: ведёт звучащую ноту между событиями. */
  readonly tracker: PitchTracker;

  private readonly analyzers: NsdfAnalyzer[] = [];
  private readonly frame: Float32Array;
  private readonly votes: BandVote[] = [];
  private readonly groups: { top: number; count: number; clarity: number; alive: boolean; maxBand: number }[] = [];
  private readonly before: Float32Array;
  private readonly long: Float32Array;
  private readonly forget: number;   // множитель памяти о громкости за один шаг проверки
  private readonly relQuiet: number; // relQuietDb как отношение энергий
  private readonly tally: Tally = { best: -1, hb: -1, note: null, count: 0, clarity: 0, rival: 0, top: 0 };
  // второй комплект — для разбора «за вычетом прежней ноты», чтобы не затирать обычный
  private readonly analyzersC: NsdfAnalyzer[] = [];
  private readonly votesC: BandVote[] = [];
  private readonly tallyC: Tally = { best: -1, hb: -1, note: null, count: 0, clarity: 0, rival: 0, top: 0 };
  private readonly comb: Float32Array;
  private readonly queue: Onset[] = [];
  private readonly onOnset = (o: Onset) => { this.queue.push(o); };

  private seen = 0;
  private sinceTick = 0;
  private pending: Pending | null = null;
  private lastNote: { midi: number; sample: number } | null = null;
  private loudPower = 0; // память о громкости недавних нот (энергия)

  // звучащая нота и шумовой порог (по кадрам)
  private held: number | null = null;
  private heldSince = 0;        // отсчёт события
  private heldConfirmed = false; // трекер тюнера её увидел
  private heldOther = 0;
  private floorPower = 0;
  // нота без атаки: что сейчас показывает трекер и кандидат на событие
  private trackNote: number | null = null;
  private softCand: { midi: number; start: number; frames: number } | null = null;
  private handlers: NoteStreamHandlers | undefined;
  private readonly onTrackerFrame = (r: TunerReading, end: number) => { this.emitFrame(r, end); };

  // аккорды. Всё создаётся при первом обращении — без expectChords памяти и времени не тратим.
  private strum: StrumFlux | null = null;
  private strumBase = 0;          // с какого отсчёта потока детектор удара считает свои отсчёты
  private strumLive = false;      // детектор удара получает звук без разрывов
  private chordChecker: ChordChecker | null = null;
  private chordBuf: Float32Array = new Float32Array(0);
  private readonly strumQueue: StrumOnset[] = [];
  private readonly onStrum = (s: StrumOnset) => { this.strumQueue.push(s); };
  private readonly recentOnsets: Onset[] = [];
  private readonly chordPending: ChordPending[] = [];
  private lastChordAttack = -1e12;

  constructor(sampleRate: number, opts: Partial<NoteStreamOptions> = {}) {
    this.sampleRate = sampleRate;
    const o = (this.opts = { ...NOTE_STREAM_DEFAULTS, ...opts });
    this.onset = new OnsetDetector(sampleRate, o);
    this.tracker = new PitchTracker(sampleRate, o.tracker);
    for (let b = 0; b < ONSET_BANDS; b++) {
      this.analyzers.push(new NsdfAnalyzer());
      this.votes.push({ lag: 0, midi: 0, clarity: 0, periods: 0, vote: false });
      this.analyzersC.push(new NsdfAnalyzer());
      this.votesC.push({ lag: 0, midi: 0, clarity: 0, periods: 0, vote: false });
      this.groups.push({ top: 0, count: 0, clarity: 0, alive: false, maxBand: 0 });
    }
    this.frame = new Float32Array(Math.ceil((sampleRate * o.maxWindowMs) / 1000) + 2);
    this.comb = new Float32Array(this.frame.length + Math.ceil(sampleRate / o.minHz) + 8);
    this.forget = Math.pow(10, (-o.relForgetDbPerSec * (o.evalStep / sampleRate)) / 10);
    this.relQuiet = Math.pow(10, -o.relQuietDb / 10);
    this.before = new Float32Array(Math.ceil(sampleRate * 0.04));
    this.long = new Float32Array(Math.ceil(sampleRate * 0.25));
  }

  /** Сколько отсчётов принято с начала потока. */
  get samplesSeen(): number { return this.seen; }

  /** Забыть всё (например, при смене устройства входа). */
  reset(): void {
    this.onset.reset(); this.tracker.reset();
    this.queue.length = 0;
    this.seen = 0; this.sinceTick = 0; this.pending = null; this.lastNote = null; this.loudPower = 0;
    this.held = null; this.heldConfirmed = false; this.heldOther = 0; this.floorPower = 0;
    this.trackNote = null; this.softCand = null;
    this.strum?.reset(); this.strumBase = 0; this.strumLive = false;
    this.strumQueue.length = 0; this.recentOnsets.length = 0; this.chordPending.length = 0; this.lastChordAttack = -1e12;
  }

  /**
   * Принять кусок звука любой длины. События приходят в handlers прямо во время вызова.
   * Результат не зависит от того, какими кусками подан звук: проверки идут ровно через каждые evalStep отсчётов.
   */
  push(samples: Float32Array, handlers?: NoteStreamHandlers): void {
    this.handlers = handlers;
    const n = samples.length, tick = this.opts.evalStep, hop = this.tracker.hopSize;
    let i = 0;
    while (i < n) {
      // до ближайшей границы: шага проверки или кадра трекера (чтобы кадр видел звук ровно до своего конца)
      const take = Math.min(n - i, tick - this.sinceTick, hop - (this.seen % hop));
      this.onset.process(samples, i, i + take, this.onOnset);
      if (this.opts.expectChords) this.feedStrum(samples, i, i + take);
      else this.strumLive = false;
      this.seen += take;
      this.tracker.push(i === 0 && take === n ? samples : samples.subarray(i, i + take), this.onTrackerFrame);
      i += take; this.sinceTick += take;
      if (this.sinceTick >= tick) { this.sinceTick = 0; this.tick(); }
    }
    this.handlers = undefined;
  }

  // ── шаг проверки ──
  private tick(): void {
    const o = this.opts, sr = this.sampleRate;
    if (o.expectChords) this.chordTick();
    // новые атаки
    for (const on of this.queue) {
      // дребезг только что принятой атаки (сильная атака всё равно рассматривается: вдруг это уже следующая нота)
      if (!on.strong && this.lastNote && on.sample - this.lastNote.sample < (o.minGapMs * sr) / 1000) continue;
      // Атака во время проверки предыдущей: это та же нота «в два приёма» (шорох пальца, потом щипок) — берём новую.
      // Но слабая атака не перебивает сильную, а слабую — только более сильная.
      const cur = this.pending;
      if (cur && !on.strong && (cur.onset.strong || on.strength <= cur.onset.strength)) continue;
      // что игра ждёт рядом с этой атакой
      const exp = o.expect ? o.expect(on.time) : null;
      this.pending = { onset: on, note: null, run: 0, peakPower: 0, startPower: 0, bestClarity: 0, expected: exp && exp.length ? exp : null, combLag: -1 };
    }
    this.queue.length = 0;
    this.loudPower *= this.forget;
    if (this.pending) this.evaluate(this.pending);
  }

  // ── аккорды ──

  /** Отдать звук детектору удара боя. Его отсчёты считаются от момента, когда игра начала ждать аккорды. */
  private feedStrum(samples: Float32Array, from: number, to: number): void {
    if (!this.strum) this.strum = new StrumFlux(this.sampleRate, this.opts.strum);
    if (!this.strumLive) { this.strum.reset(); this.strumBase = this.seen; this.strumLive = true; this.strumQueue.length = 0; }
    this.strum.process(samples, from, to, this.onStrum);
  }

  /**
   * Шаг проверки для аккордов: новые удары → «какие аккорды игра ждёт рядом?» → кусок звука после удара в очередь;
   * куски, которые уже целиком пришли, — на проверку.
   */
  private chordTick(): void {
    const o = this.opts, sr = this.sampleRate, now = this.seen;
    // атаки детектора громкости запоминаем: у них точное время, удару по росту спектра оно пригодится
    for (const on of this.queue) { this.recentOnsets.push(on); if (this.recentOnsets.length > 12) this.recentOnsets.shift(); }
    for (const s of this.strumQueue) {
      const trig = s.triggerSample + this.strumBase;
      let attack = s.sample + this.strumBase, strength = 2 * s.flux, soft = true;
      // Тот же удар глазами детектора громкости: самая сильная атака незадолго до срабатывания, а если перед ней
      // есть почти такая же (первая струна удара) — она.
      const lo = trig - (o.chordMatchMs * sr) / 1000, hi = trig + 0.005 * sr;
      let best: Onset | null = null;
      for (const on of this.recentOnsets) if (on.sample >= lo && on.sample <= hi && (!best || on.strength > best.strength)) best = on;
      if (best) {
        const top = best.strength;
        for (const on of this.recentOnsets) if (on.sample >= lo && on.sample < best.sample && on.strength >= top - 3) best = on;
        attack = best.sample; strength = best.strength; soft = false;
      }
      // остальные струны того же удара — не новый удар
      if (attack - this.lastChordAttack < (o.chordStrumMs * sr) / 1000) continue;
      const cands = o.expectChords!(attack / sr);
      if (!cands || !cands.length) continue;
      // предыдущий удар ещё ждёт своего куска звука — его кусок кончается там, где начался этот удар
      const cut = Math.floor(attack - 0.005 * sr);
      for (const p of this.chordPending) if (p.to > cut) p.to = Math.max(p.from, cut);
      const from = Math.ceil(attack + (o.chordSkipMs * sr) / 1000);
      this.chordPending.push({ attack, strength, flux: s.flux, soft, candidates: cands, from, to: from + Math.round((o.chordWindowMs * sr) / 1000) });
      this.lastChordAttack = attack;
    }
    this.strumQueue.length = 0;
    while (this.chordPending.length && this.chordPending[0].to <= now) this.checkChord(this.chordPending.shift()!);
  }

  /** Кусок звука после удара пришёл целиком: проверить на каждый аккорд-кандидат и сообщить. */
  private checkChord(p: ChordPending): void {
    const o = this.opts, sr = this.sampleRate, h = this.handlers;
    const W = p.to - p.from;
    if (!h?.onChord || W < (o.chordMinWindowMs * sr) / 1000) return;
    if (!this.chordChecker) this.chordChecker = new ChordChecker(sr, o.chordCheck);
    if (this.chordBuf.length < W) this.chordBuf = new Float32Array(W);
    const buf = this.chordBuf.subarray(0, W);
    if (!this.onset.copy(0, p.from, W, buf)) return;
    const ck = this.chordChecker;
    ck.analyze(buf);
    const n = p.candidates.length;
    for (let c = 0; c < n; c++) {
      const r = ck.check(p.candidates[c]);
      h.onChord({
        time: p.attack / sr, confirmedAt: this.seen / sr,
        expected: [...p.candidates[c]], found: r.found, missing: r.missing,
        scores: r.notes.map((x) => ({ midi: x.midi, score: x.score })),
        strength: p.strength, flux: p.flux, rms: r.rms,
        fromMs: ((p.from - p.attack) / sr) * 1000, toMs: ((p.to - p.attack) / sr) * 1000,
        candidate: c, candidates: n, soft: p.soft,
      });
    }
  }

  private evaluate(p: Pending): void {
    const o = this.opts, sr = this.sampleRate, det = this.onset, now = this.seen;
    const s0 = p.onset.sample;
    let start = Math.ceil(s0 + (o.skipMs * sr) / 1000);
    let W = now - start;
    const maxW = Math.floor((o.maxWindowMs * sr) / 1000);
    if (W > maxW) { start = now - maxW; W = maxW; }
    if (W < (o.minWindowMs * sr) / 1000) return;

    // громкость: сразу после атаки, сейчас и пик
    const lvlWin = Math.round(0.01 * sr);
    if (p.startPower === 0) {
      p.startPower = det.power(0, s0, Math.min(now, s0 + lvlWin)) || 0;
      p.peakPower = p.startPower;
    }
    const curPower = det.power(0, now - lvlWin, now) || 0;
    if (curPower > p.peakPower) p.peakPower = curPower;
    const ageMs = ((now - s0) / sr) * 1000;

    // три полосы голосуют
    let votes = this.votes, analyzers = this.analyzers;
    let T = this.vote(start, W);
    // Игра ждёт ноту, а перед атакой ещё звенела прежняя. Сумма двух нот
    // обманывает разбор в обе стороны: G3 поверх E3 читается как G2, A2 поверх G2 — как «между ними». Поэтому прежнюю
    // ноту вычитаем (x(t) − x(t − её период)) и разбираем остаток: в нём только то, что появилось после атаки.
    const exp = p.expected;
    let viaComb = false, share = NaN, hold = false;
    let cleanLag = 0; // период той же ноты по остатку (0 — остаток не разбирали или там другая нота)
    if (exp) {
      if (p.combLag < 0) p.combLag = this.ringingLag(s0);
      if (p.combLag > 0) {
        // Страховка от «услышал то, что хотел»: остаток должен быть существенным. Если после вычитания прежней ноты
        // осталось мало, значит заново сыграна ОНА ЖЕ (или её октава), и в остатке не нота, а огрызок атаки.
        share = this.residualShare(s0, p.combLag, now);
        if (share !== share) hold = ageMs < 40; // после атаки не прошло полутора периодов прежней ноты — рано судить
        else if (share >= o.combMinShare) {
          const Tc = this.vote(start, W, p.combLag);
          if (Tc.note !== null && Tc.note === T.note) cleanLag = this.votesC[Tc.hb].lag;
          else if (Tc.note !== null) {
            const inClean = exp.includes(Tc.note), inPlain = T.note !== null && exp.includes(T.note);
            const d = T.note === null ? 0 : Math.abs(T.note - Tc.note);
            const octave = d === 12 || d === 19 || d === 24;
            if (inClean && !inPlain) {
              // Остаток называет ожидаемую ноту, обычный разбор — нет. Верим остатку, если обычный разбор не возражает
              // единогласно: три полосы за одну чужую ноту (не октаву ожидаемой) и чётче, чем остаток.
              viaComb = !(T.note !== null && T.count >= ONSET_BANDS && T.clarity >= Tc.clarity && !octave);
            } else if (inPlain && !inClean && Tc.count >= 2 && Tc.clarity >= o.clarityAgree) {
              // Наоборот: обычный разбор называет ожидаемую, а остаток уверенно (две полосы из трёх) — другую.
              // Это может быть та же иллюзия суммы двух нот, только «в пользу игрока», — такое засчитывать нельзя.
              // Остатку верим ровно в двух случаях, где иллюзия известна:
              //   • остаток — октавой выше: ждали G2, сыграли G3 поверх E3 — сумма читается как G2;
              //   • обычный разбор попал МЕЖДУ прежней нотой и остатком: ждали A#2, сыграли B2 поверх A2 —
              //     сумма читается как «A#2 +42 цента».
              // В остальных случаях прав обычный разбор: вычитание само искажает ноту, если она октавой ниже прежней
              // (у E2 поверх E3 оно съедает чётные обертоны, и остаток «звучит» как A#3).
              const up = Tc.note - T.note!;
              const pm = this.votes[T.hb].midi, cm = this.votesC[Tc.hb].midi, om = freqToMidi(sr / p.combLag);
              viaComb = up === 12 || up === 24 || (Math.abs(up) <= 2 && (pm - om) * (cm - pm) > 0);
            }
            if (viaComb) { T = Tc; votes = this.votesC; analyzers = this.analyzersC; }
          }
        }
      }
    }
    const best = T.best, hb = T.hb, bestCount = T.count, bestClarity = T.clarity;
    if (T.top > p.bestClarity) p.bestClarity = T.top;
    let note = T.note;
    let accept = false;
    let lowShare = NaN;
    if (note !== null) {
      accept = bestCount >= 2 ? bestClarity >= o.clarityAgree : bestClarity >= o.claritySolo && T.rival < o.clarityBlock;
      // Низкий тон, который слышит одна полоса из трёх, — гул корпуса, а не струна: у струны есть обертоны,
      // и её период видят и полосы без основного тона.
      if (bestCount < 2 && sr / votes[hb].lag < o.knockMaxHz) accept = false;
      // Низкая нота без низа — мираж: две звенящие верхние ноты (G#4 и C5) складываются в «общий период» G#2,
      // хотя ниже 250 Гц при этом пусто. У настоящей басовой ноты там основной тон и вторая гармоника.
      if (sr / votes[hb].lag < o.lowNoteHz) {
        const e0 = det.power(0, start, now), e1 = det.power(1, start, now);
        lowShare = e0 > 0 ? Math.max(0, 1 - e1 / e0) : 0;
        if (lowShare < o.lowNoteMinShare) { accept = false; note = null; }
      }
    }
    if (note !== null && note === p.note) p.run++; else { p.note = note; p.run = note === null ? 0 : 1; }

    // затухание: два окна длиной в период (5…13 мс) — сразу после атаки и сейчас
    let decay = NaN, purity = NaN;
    if (best >= 0) {
      const lag = votes[hb].lag;
      const D = Math.round(Math.min(0.013 * sr, Math.max(0.005 * sr, lag)));
      const a0 = Math.ceil(s0 + (o.skipMs * sr) / 1000);
      const span = now - a0 - D;
      if (span >= (o.decaySpanMs * sr) / 1000) {
        const A = det.power(0, a0, a0 + D), B = det.power(0, now - D, now);
        if (A > 0 && B > 0) decay = (10 * Math.log10(A / B)) / (span / sr);
      }
      // «чистота»: NSDF всей полосы на половине периода (−1 — один основной тон, без обертонов)
      const an0 = analyzers[0], half = Math.round(lag / 2);
      if (half >= 1 && half < an0.nsdf.length) purity = an0.nsdf[half];
    }

    let decision: NoteStreamDebug['decision'] = 'wait';
    const dropDb = p.peakPower > 0 && curPower > 0 ? 10 * Math.log10(p.peakPower / curPower) : 0;
    if ((Math.sqrt(p.peakPower) < o.minNoteRms || p.peakPower < this.loudPower * this.relQuiet) && ageMs >= 20) {
      decision = 'quiet';
    } else if (dropDb >= o.knockDropDb) {
      decision = 'knock';
    } else if (accept && p.run >= o.stableTicks && note !== null && !hold && !(exp && !exp.includes(note) && ageMs < o.expectPatienceMs)) {
      // (игра ждёт другую ноту — с чужой не торопимся: проверка ожидаемой ещё может набрать свои периоды)
      const hz = sr / votes[hb].lag;
      const suspicious = hz < o.knockMaxHz && purity < o.knockPurity;
      if (!suspicious || (decay === decay && decay < o.maxDecayDbPerSec)) decision = 'note';
    }
    if (decision === 'wait' && ageMs >= o.confirmMaxMs) {
      decision = p.bestClarity < o.clarityVote ? 'noise' : 'no-pitch';
    }

    const h = this.handlers;
    if (h?.onDebug) {
      h.onDebug({
        time: now / sr, attackTime: p.onset.time, windowMs: (W / sr) * 1000,
        bands: votes.map((v) => ({ midi: v.midi, clarity: v.clarity, periods: v.periods, vote: v.vote })),
        note, votes: bestCount, decision, decayDbPerSec: decay, purity, lowShare,
        ...(exp ? { expected: exp, verified: viaComb, residualShare: share } : null),
      });
    }
    if (decision === 'wait') return;

    this.pending = null;
    const rms = Math.sqrt(p.startPower);
    const strong = p.onset.strong;
    if (decision !== 'note') {
      // слабая атака без ноты — просто шорох, о нём не сообщаем
      if (strong) h?.onAttack?.({ time: p.onset.time, strength: p.onset.strength, accepted: false, reason: decision, decidedAt: now / sr, rms });
      return;
    }
    const midi = note!;
    // та же нота сразу после себя самой — отзвук, а не переигрывание
    if (this.lastNote && this.lastNote.midi === midi && s0 - this.lastNote.sample < (o.sameNoteGapMs * sr) / 1000) return;
    // Та же нота, что уже звучит, — переигрывание? Только если атака сильная и видна в полосах самой ноты:
    // слабая или целиком «в щелчке» (шорох пальцев по струне) — не переигрывание.
    if (midi === this.held && (!strong || p.onset.bodyStrength < o.reattackRiseDb)) return;
    // Струну дёрнули заново или она просто звенит дальше? Сравниваем период сразу после атаки с периодом до неё:
    // если звук продолжается «в фазе», это не новая нота (стук или шорох поверх звенящей струны).
    // Ноту, найденную в остатке после вычитания прежней, так не проверяем: остаток — по построению не продолжение.
    // И ожидаемую ноту с другим периодом, чем звенел до атаки, тоже: кусок в один период D3 похож «по фазе»
    // на D#3 (частоты отличаются на 6 %), и проверка принимала новую ноту за продолжение старой.
    let mayContinue = !viaComb;
    if (mayContinue && exp && exp.includes(midi)) {
      if (p.combLag < 0) p.combLag = this.ringingLag(s0);
      if (p.combLag > 0) {
        const r = votes[hb].lag / p.combLag, k = r >= 1 ? r / Math.round(r) : r * Math.round(1 / r);
        mayContinue = Math.abs(1200 * Math.log2(k)) < 50; // тот же период (или его кратный) — значит, может и продолжаться
      }
    }
    if (mayContinue && this.continues(hb, s0, votes[hb].lag, now)) return;
    let lag = votes[hb].lag;
    if (viaComb) {
      // частота — по остатку, как есть
    } else if (cleanLag > 0) {
      // Прежняя нота ещё звенит и тянет период к себе (G3 поверх E3 — до −40 центов): частоту берём по остатку без неё.
      lag = cleanLag;
    } else if (votes[hb].periods >= o.refineMinPeriods) {
      lag = analyzers[hb].refine(sr, lag, o.refineHarmonics, o.refineMinClarity);
    }
    const hz = sr / lag;
    const cents = centsOff(hz, midi);
    const confidence = Math.max(0, Math.min(1, (bestClarity - 0.5) / 0.45)) * (bestCount >= 3 ? 1 : bestCount === 2 ? 0.9 : 0.75);
    this.lastNote = { midi, sample: s0 };
    if (p.peakPower > this.loudPower) this.loudPower = p.peakPower;
    this.held = midi; this.heldSince = now; this.heldConfirmed = false; this.heldOther = 0;
    h?.onAttack?.({ time: p.onset.time, strength: p.onset.strength, accepted: true, decidedAt: now / sr, rms, midi });
    h?.onNote?.({
      midi, name: noteName(midi), time: p.onset.time, confidence, hz, cents, rms, confirmedAt: now / sr,
      strength: p.onset.strength, clarity: bestClarity, bands: bestCount, soft: false,
      ...(exp ? { expected: exp.includes(midi), verified: viaComb && exp.includes(midi) } : null),
    });
  }

  /**
   * Звенит ли что-то перед атакой: период звука в окне ringWindowMs до неё (отсчёты, с долями) или 0.
   * Зная период, прежнюю ноту можно вычесть из звука после атаки — см. vote(…, combLag).
   */
  private ringingLag(s0: number): number {
    const o = this.opts, sr = this.sampleRate, det = this.onset;
    const W = Math.min(this.frame.length - 2, Math.round((o.ringWindowMs * sr) / 1000));
    const start = Math.floor(s0 - 0.003 * sr) - W;
    if (start < 0) return 0;
    const f = this.frame.subarray(0, W);
    let lag = 0, clarity = 0;
    for (let b = 0; b < 2; b++) { // «вся» и «без гула»: берём, где период чётче
      const an = this.analyzersC[b];
      if (!det.copy(b, start, W, f)) continue;
      an.compute(f, sr, o.minHz, o.maxHz);
      const i = an.pick(o.peakThreshold);
      if (i >= 0 && an.peakVal[i] > clarity) { clarity = an.peakVal[i]; lag = an.peakLag[i]; }
    }
    return clarity >= o.ringClarity ? lag : 0;
  }

  /**
   * Какая доля энергии осталась после вычитания прежней ноты (полоса «без гула», от периода после атаки и до now).
   * У другой ноты остаток не меньше её самой (~1 и больше); у ТОЙ ЖЕ ноты, сыгранной заново, или её октавы
   * вычитается и она сама — остаётся мало. NaN — после атаки ещё не прошло полутора периодов.
   */
  private residualShare(s0: number, combLag: number, now: number): number {
    const a0 = Math.ceil(s0), P = Math.round(combLag);
    const n = Math.min(now - a0, this.frame.length - 2);
    if (n - P < P / 2) return NaN;
    const y = this.frame.subarray(0, n);
    if (!this.copyComb(1, a0, n, combLag, y)) return NaN;
    let l = 0;
    for (let i = P; i < n; i++) l += y[i] * y[i];
    const ex = this.onset.power(1, a0 + P, a0 + n) * (n - P);
    return ex > 0 ? l / ex : NaN;
  }

  /**
   * Отсчёты полосы band [start, start + W) за вычетом самих себя периодом combLag раньше: то, что звучало до атаки
   * и звенит дальше с этим периодом, гасится; новая нота остаётся (тоже «гребёнкой», но её период от этого не меняется).
   */
  private copyComb(band: number, start: number, W: number, combLag: number, out: Float32Array): boolean {
    const D = Math.floor(combLag), fr = combLag - D, tmp = this.comb;
    if (W + D + 1 > tmp.length || !this.onset.copy(band, start - D - 1, W + D + 1, tmp)) return false;
    // x(t − combLag) — линейно между соседними отсчётами (полосы обрезаны на 2 кГц, этого хватает)
    for (let i = 0; i < W; i++) out[i] = tmp[i + D + 1] - ((1 - fr) * tmp[i + 1] + fr * tmp[i]);
    return true;
  }

  /**
   * Высота по трём полосам на отсчётах [start, start + W): заполняет this.votes и считает голоса.
   *
   * Полосы, назвавшие одну ноту, — группа. Если две группы назвали ноту и её нижнюю октаву (или дуодециму),
   * это одна нота, и надо понять, какая:
   *   • нижнюю ноту назвала более «чистая» полоса (без гула), чем верхнюю — верим нижней: выдумать период
   *     вдвое длиннее без гула нечем, а вот перепутать ноту с её октавой вверх полоса «вся» может;
   *   • верхнюю назвала более «чистая» полоса — это либо гул корпуса под нотой сложился с её обертонами
   *     в «общий период» вдвое-втрое длиннее (верна верхняя), либо в полосе без основного тона остались
   *     одни чётные обертоны (верна нижняя). Верим той, где период чётче.
   * Голоса обеих групп складываются.
   */
  private vote(start: number, W: number, combLag = 0): Tally {
    const o = this.opts, sr = this.sampleRate, det = this.onset;
    // combLag > 0 — разбор «за вычетом прежней ноты», у него свой комплект: обычный не затирается
    const votes = combLag > 0 ? this.votesC : this.votes, T = combLag > 0 ? this.tallyC : this.tally;
    const analyzers = combLag > 0 ? this.analyzersC : this.analyzers;
    T.best = -1; T.hb = -1; T.note = null; T.count = 0; T.clarity = 0; T.rival = 0; T.top = 0;
    for (let b = 0; b < ONSET_BANDS; b++) {
      const v = votes[b], an = analyzers[b];
      v.vote = false; v.clarity = 0; v.midi = 0; v.periods = 0; v.lag = 0;
      const f = this.frame.subarray(0, W);
      if (!(combLag > 0 ? this.copyComb(b, start, W, combLag, f) : det.copy(b, start, W, f))) continue;
      an.compute(f, sr, o.minHz, o.maxHz);
      const i = an.pick(o.peakThreshold);
      if (i < 0) continue;
      const lag = an.peakLag[i], hz = sr / lag;
      v.lag = lag; v.midi = freqToMidi(hz); v.clarity = Math.min(1, an.peakVal[i]); v.periods = W / lag;
      v.vote = v.clarity >= o.clarityVote && v.periods >= (hz < 2 * o.minHz ? o.periodsLow : o.periodsHigh);
      if (v.vote && v.clarity > T.top) T.top = v.clarity;
    }
    const groups = this.groups;
    let ng = 0;
    for (let b = 0; b < ONSET_BANDS; b++) {
      const v = votes[b];
      if (!v.vote) continue;
      let g = 0;
      while (g < ng && Math.abs(votes[groups[g].top].midi - v.midi) > 0.6) g++;
      if (g === ng) { groups[ng].top = b; groups[ng].count = 1; groups[ng].clarity = v.clarity; groups[ng].alive = true; groups[ng].maxBand = b; ng++; }
      else { groups[g].count++; groups[g].maxBand = b; if (v.clarity > groups[g].clarity) { groups[g].clarity = v.clarity; groups[g].top = b; } }
    }
    for (let i = 0; i < ng; i++) {
      for (let j = i + 1; j < ng; j++) {
        const gi = groups[i], gj = groups[j];
        if (!gi.alive || !gj.alive) continue;
        const d = Math.abs(votes[gi.top].midi - votes[gj.top].midi);
        if (Math.abs(d - 12) > 0.6 && Math.abs(d - 19) > 0.6 && Math.abs(d - 24) > 0.6) continue;
        const hi = votes[gi.top].midi > votes[gj.top].midi ? gi : gj, lo = hi === gi ? gj : gi;
        const win = lo.maxBand > hi.maxBand ? lo : hi.clarity > lo.clarity ? hi : lo, lose = win === hi ? lo : hi;
        win.count += lose.count; lose.alive = false;
      }
    }
    for (let g = 0; g < ng; g++) {
      const G = groups[g];
      if (!G.alive) continue;
      if (G.count > T.count || (G.count === T.count && G.clarity > T.clarity)) {
        if (T.best >= 0 && T.clarity > T.rival) T.rival = T.clarity;
        T.best = G.top; T.count = G.count; T.clarity = G.clarity;
      } else if (G.clarity > T.rival) T.rival = G.clarity;
    }
    if (T.best < 0) return T;
    // Частоту берём у полосы «без гула», если она за эту ноту: «вся» в первые миллисекунды врёт вниз на 40–60 центов
    // (гул корпуса рядом с основным тоном тянет период).
    T.hb = T.best;
    for (const b of HZ_BAND_ORDER) if (votes[b].vote && Math.abs(votes[b].midi - votes[T.best].midi) <= 0.6) { T.hb = b; break; }
    T.note = Math.round(votes[T.hb].midi);
    return T;
  }

  /**
   * Когда началась нота без атаки: идём назад от now, пока звук ещё периодичен с её периодом (NSDF в окне
   * из двух периодов), и возвращаем номер отсчёта, где эта периодичность появилась. −1 — не нашли начала.
   */
  private pitchStart(band: number, lag: number, now: number, notBefore: number): number {
    const sr = this.sampleRate, det = this.onset, buf = this.long;
    const L = Math.round(lag), W = Math.max(2 * L, Math.round(0.006 * sr)), span = W + L;
    const back = Math.min(buf.length, det.historySamples - 2, now, Math.max(span, now - Math.floor(notBefore)));
    if (back < span || !det.copy(band, now - back, back, buf)) return -1;
    const step = Math.max(1, Math.round(0.002 * sr));
    let earliest = -1;
    for (let st = back - span; st >= 0; st -= step) {
      let a = 0, m = 0;
      for (let i = st, e = st + W; i < e; i++) { const x = buf[i], y = buf[i + L]; a += x * y; m += x * x + y * y; }
      if (m < 1e-14 || (2 * a) / m < 0.5) break;
      earliest = st;
    }
    if (earliest < step) return -1; // не нашли или периодично до самого края буфера — начала не видно
    // в самом раннем «ещё периодичном» окне новая нота занимает примерно две трети
    return now - back + earliest + 0.3 * span;
  }

  /**
   * Звук после атаки — продолжение того, что звучало до неё? Кусок перед самым решением сравнивается с куском
   * до атаки, сдвинутым на целое число периодов (NSDF, полоса band). Продолжается «в фазе» и не стало громче —
   * значит, струну не дёргали.
   */
  private continues(band: number, s0: number, lag: number, now: number): boolean {
    const o = this.opts, sr = this.sampleRate, det = this.onset;
    // кусок: целое число периодов, не короче 4 мс
    const periods = Math.max(1, Math.ceil((0.004 * sr) / lag));
    const seg = Math.round(periods * lag);
    const beforeStart = Math.floor(s0 - 0.003 * sr) - seg; // с запасом 3 мс до атаки
    const nowStart = now - seg;
    const k = Math.round((nowStart - beforeStart) / lag);
    if (k < 1) return false;
    const base = Math.round(k * lag), tol = Math.ceil(base * 0.004) + 1;
    const cur = this.frame, old = this.before;
    if (seg > cur.length || seg + 2 * tol > old.length) return false;
    if (!det.copy(band, nowStart, seg, cur) || !det.copy(band, nowStart - base - tol, seg + 2 * tol, old)) return false;
    let eCur = 0;
    for (let i = 0; i < seg; i++) eCur += cur[i] * cur[i];
    let best = -1, bestOld = 0;
    for (let d = 0; d <= 2 * tol; d++) {
      let a = 0, eOld = 0;
      for (let i = 0; i < seg; i++) { const y = old[i + d]; a += cur[i] * y; eOld += y * y; }
      const c = eCur + eOld > 1e-14 ? (2 * a) / (eCur + eOld) : 0;
      if (c > best) { best = c; bestOld = eOld; }
    }
    return best >= o.continuationClarity && eCur <= bestOld * o.continuationGain * o.continuationGain;
  }

  /** Событие о ноте без атаки (см. NoteEvent.soft). midi назвал трекер тюнера, fallback — его оценка начала. */
  private emitSoft(midi: number, fallback: number, r: TunerReading, end: number, rms: number): void {
    const o = this.opts, last = this.lastNote, sr = this.sampleRate;
    if (last && last.midi === midi) return; // об этой ноте уже сообщила атака
    // скачок трекера на октаву или дуодециму от звучащей ноты — почти всегда его ошибка, а не легато
    if (this.held !== null) { const d = Math.abs(midi - this.held); if (d === 12 || d === 19 || d === 24) return; }
    // перепроверяем тремя полосами на последних 40 мс: трекер смотрит на «всю» полосу и может принять гул за ноту
    const W = Math.min(Math.round(0.04 * sr), this.frame.length - 2);
    const T = this.vote(end - W, W);
    if (T.note !== midi || T.clarity < o.clarityAgree) return;
    if (T.count < 2 && sr / this.votes[T.hb].lag < o.knockMaxHz) return; // гул корпуса, см. evaluate()
    const lag = this.votes[T.hb].lag;
    // когда она началась: ищем назад, где появился её период; не вышло — по задержке трекера
    let sample = this.pitchStart(T.hb, lag, end, last ? last.sample + 0.02 * sr : 0);
    if (sample < 0) sample = fallback;
    sample = Math.max(0, sample);
    if (last && sample <= last.sample) return;
    const hz = sr / lag;
    this.lastNote = { midi, sample };
    this.held = midi; this.heldSince = end; this.heldConfirmed = true; this.heldOther = 0;
    this.handlers?.onNote?.({
      midi, name: noteName(midi), time: sample / sr, confidence: 0.6 * Math.max(0, Math.min(1, (T.clarity - 0.5) / 0.45)),
      hz, cents: centsOff(hz, midi), rms, confirmedAt: end / sr, strength: 0, clarity: T.clarity, bands: T.count, soft: true,
    });
  }

  // ── кадр для графика (по шагу трекера тюнера, ~11 мс) ──
  private emitFrame(r: TunerReading, end: number): void {
    const o = this.opts, sr = this.sampleRate, hop = this.tracker.hopSize;
    const power = this.onset.power(0, end - hop, end) || 0;
    // пол комнаты: вниз — сразу, вверх — медленно (+3 дБ/с)
    if (this.floorPower === 0 || power < this.floorPower) this.floorPower = Math.max(power, 1e-12);
    else this.floorPower *= Math.pow(10, (3 * (hop / sr)) / 10);
    const rms = Math.sqrt(power);
    const gate = rms >= o.gateRms && power >= this.floorPower * o.gateRatio * o.gateRatio;

    // нота без атаки: трекер перешёл на новую ноту, а события о ней не было
    if (o.legato) {
      if (r.midi !== this.trackNote) {
        this.trackNote = r.midi;
        this.softCand = r.midi === null ? null : { midi: r.midi, start: this.tracker.noteStartSample, frames: 0 };
      } else if (this.softCand && ++this.softCand.frames >= o.legatoFrames && !this.pending) {
        const c = this.softCand;
        this.softCand = null;
        this.emitSoft(c.midi, c.start - (o.legatoDelayMs * sr) / 1000, r, end, rms);
      }
    }

    // звучащая нота
    if (this.held !== null) {
      if (r.midi === this.held) { this.heldConfirmed = true; this.heldOther = 0; }
      else if (r.midi !== null) {
        // трекер уверенно держит другую ноту (легато без атаки или ошибка в первые миллисекунды) — показываем её
        if (r.stable && ++this.heldOther >= 3) { this.held = r.midi; this.heldConfirmed = true; this.heldOther = 0; }
      } else if (this.heldConfirmed || ((end - this.heldSince) / sr) * 1000 > o.heldMaxMs) {
        this.held = null;
      }
    }
    const fn = this.handlers?.onFrame;
    if (!fn) { this.onset.takeView(); return; }
    const view = this.onset.takeView();
    fn({
      time: end / sr, rms, onsetEnv: view.env, threshold: view.threshold,
      midi: this.held ?? (r.stable ? r.midi : null), gate, riseDb: view.riseDb,
    });
  }
}
