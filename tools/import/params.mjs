// Параметры импорта — все пороги чистки и раскладки в одном месте. Каждый меняется флагом CLI и попадает в отчёт.

/** @type {Record<string, {value:number, flag:string, about:string}>} */
export const PARAM_DEFS = {
  minMidi: { value: 40, flag: '--min-midi', about: 'самая низкая нота (E2 — открытая шестая струна)' },
  maxMidi: { value: 76, flag: '--max-midi', about: 'самая высокая нота (E5 — 12-й лад первой струны)' },
  minDur: { value: 0.06, flag: '--min-dur', about: 'ноты короче этого (сек) убираем' },
  minVel: { value: 0.2, flag: '--min-vel', about: 'ноты тише этого (0…1) убираем' },
  maxPoly: { value: 6, flag: '--max-poly', about: 'не больше стольких нот одновременно' },
  chordGap: { value: 0.035, flag: '--chord-gap', about: 'ноты, начавшиеся с разрывом не больше этого (сек), — один удар' },
  chordSpan: { value: 0.09, flag: '--chord-span', about: 'весь удар боя от первой струны до последней — не дольше (сек)' },
  refineWindow: { value: 0.07, flag: '--refine-window', about: 'как далеко от времени ноты искать атаку в записи (сек)' },
  maxShift: { value: 0.5, flag: '--max-shift', about: 'самый большой общий сдвиг MIDI относительно записи, который ищем (сек)' },
  maxFret: { value: 12, flag: '--max-fret', about: 'не выше этого лада' },
  maxStretch: { value: 4, flag: '--max-stretch', about: 'растяжка пальцев в аккорде, ладов' },
  mediumMinGap: { value: 0.24, flag: '--medium-gap', about: 'medium: между событиями не меньше (сек) — так прореживаются быстрые пассажи' },
  easyMinGap: { value: 0.5, flag: '--easy-gap', about: 'easy: между событиями не меньше (сек) — это и есть «не больше двух нот в секунду»' },
  easyMaxJump: { value: 4, flag: '--easy-jump', about: 'easy: без скачков руки дальше стольких ладов подряд' },
  bpFrame: { value: 0.3, flag: '--bp-frame', about: 'Basic Pitch: порог «нота звучит» (0…1)' },
  bpOnset: { value: 0.5, flag: '--bp-onset', about: 'Basic Pitch: порог «нота началась» (0…1)' },
  overtoneRatio: { value: 0.8, flag: '--overtone-ratio', about: 'Basic Pitch: нота на октаву выше другой и тише её во столько раз — обертон, убираем (0 — не убирать)' },
  overtoneMaxNotes: { value: 2, flag: '--overtone-max-notes', about: 'Basic Pitch: обертоны ищем, только если вместе началось не больше стольких нот (в аккордах октавы настоящие)' },
  doubtVel: { value: 0.45, flag: '--doubt-vel', about: 'сверка: о ноте, которую слышно, а в MIDI нет, пишем в отчёт, только если она не тише этого (0…1)' },
  keepNoAttack: { value: 0, flag: '--keep-no-attack', about: 'Basic Pitch без MIDI: 1 — оставлять распознанные ноты, рядом с которыми в записи нет атаки (обычно это отзвуки, их убираем)' },
  bpMinLen: { value: 11, flag: '--bp-min-len', about: 'Basic Pitch: самая короткая нота, кадров по 11,6 мс' },
};

export const DEFAULT_PARAMS = Object.fromEntries(Object.entries(PARAM_DEFS).map(([k, d]) => [k, d.value]));

/** Имя параметра по флагу CLI: '--min-dur' → 'minDur'. */
export function paramByFlag(flag) {
  for (const [k, d] of Object.entries(PARAM_DEFS)) if (d.flag === flag) return k;
  return null;
}
