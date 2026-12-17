// import-report.md — что сделал импорт, простыми словами. Чистая функция: данные → текст.
import { PARAM_DEFS } from './params.mjs';
import { timecode } from './clean.mjs';

const WHY = {
  ghost: 'призраки (и короткие, и тихие сразу)',
  short: 'слишком короткие',
  quiet: 'слишком тихие',
  range: 'вне диапазона гитары',
  dup: 'повтор той же ноты в одном ударе',
  poly: 'лишние: больше шести нот разом',
  overtone: 'обертоны (эхо ноты на октаву выше)',
  noattack: 'распознаны, но атаки рядом нет (отзвуки)',
  unheard: 'есть в MIDI, а в записи нет ни атаки, ни ноты',
  unplaced: 'не уложились на гриф',
};
const SOURCE = {
  midi: '`guitar.mid` (Basic Pitch не запускался)',
  'basic-pitch': 'распознавание из `stems/guitar.wav` (Basic Pitch), MIDI не использовался',
  'midi+basic-pitch': '`guitar.mid`, сверенный с тем, что слышит Basic Pitch в `stems/guitar.wav`',
};
const ms = (x) => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x))} мс`;

/**
 * @param {object} r  всё, что накопил импорт: { slug, command, made, check, kept, audio, midiInfo, bpInfo, files }
 */
export function buildReport(r) {
  const { made, check } = r;
  const c = made.chart, imp = c.import, st = made.steps, t = st.timing;
  const L = [];
  L.push(`# Отчёт импорта: ${c.title}`, '');
  L.push(`Папка \`songs/${r.slug}\`, импорт ${imp.importedAt}. Команда: \`${r.command}\``, '');
  if (r.kept) L.push('> **`chart.json` уже был и оставлен как есть** (его могли править руками). Этот отчёт — о том, что импорт', '> получил бы сейчас; перезаписать чарт — добавь `--force`. Превью собрано по чарту, который лежит в папке.', '');
  else L.push('`chart.json` записан заново.', '');

  L.push('## Что вышло', '');
  L.push('| уровень | событий | в секунду (в среднем) | максимум за любую секунду |', '|---|---|---|---|');
  for (const k of ['hard', 'medium', 'easy']) L.push(`| ${k} | ${imp.counts[k]} | ${imp.notesPerSec[k]} | ${imp.maxPerSec[k]} |`);
  L.push('', `Длина песни ${c.duration} с, темп ${c.bpm} BPM. «Событие» — одна нота или один удар по аккорду. «В среднем» — по тем местам, где гитара играет.`, '');

  L.push('## Вход', '');
  L.push('| дорожка | частота | каналы | формат | длина |', '|---|---|---|---|---|');
  for (const s of check.stems) { const i = check.infos[s]; if (i) L.push(`| \`stems/${s}\`${s === check.guitar ? ' — гитара' : ''} | ${i.sampleRate} Гц | ${i.channels} | ${i.bits} бит${i.float ? ' float' : ''} | ${i.duration.toFixed(2)} с |`); }
  L.push('');
  if (check.warnings.length) { L.push('Предупреждения:'); for (const w of check.warnings) L.push(`- ${w}`); L.push(''); }

  L.push('## Откуда ноты', '');
  L.push(`Источник: ${SOURCE[imp.source]}.`, '');
  if (r.midiInfo) L.push(`- В \`guitar.mid\`: ${r.midiInfo.notes} нот, дорожек с нотами — ${r.midiInfo.tracks}, темп в файле — ${r.midiInfo.tempos.join(', ') || 'не указан'}.`);
  if (r.midiSkipped) L.push('- `guitar.mid` в папке есть, но не читался: стоит флаг `--no-midi`.');
  if (r.bpInfo) L.push(`- Basic Pitch услышал ${r.bpInfo.notes} нот${st.heardNotes != null ? ` (после чистки — ${st.heardNotes})` : ''}; ${r.bpInfo.cached ? 'ответ модели взят из кэша' : `модель считала ${r.bpInfo.seconds.toFixed(1)} с (${r.bpInfo.backend})`}.`);
  if (r.bpError) L.push(`- Basic Pitch не запустился (${r.bpError}) — сверки с записью нет.`);
  if (st.shiftBy) L.push(`- Общий сдвиг MIDI относительно записи: **${ms(st.shift * 1000)}** (медиана по атакам в записи; + значит, что в записи ноты звучат позже, чем стоят в MIDI).` +
    (st.shiftCoarse ? ` Сдвиг большой, поэтому сначала весь MIDI подвинут на ${ms(st.shiftCoarse * 1000)} (оценка по: ${made.compare ? 'нотам, которые слышит Basic Pitch' : 'атакам'}), а потом каждое событие уточнено по своей атаке.` : ' Он поправлен: каждое событие поставлено на свою атаку.'));
  if (made.compare) {
    const cm = made.compare;
    L.push(`- Сверка MIDI с записью: совпало ${cm.matched} нот; есть в MIDI, но не слышно — ${cm.onlyMidi.length}; слышно, но нет в MIDI — ${cm.onlyAudio.length}; октавных расхождений — ${cm.octave.length}.`);
    L.push('  Внутри удара боя распознавание честно не слышит одну-две ноты из шести, поэтому в «сомнительные места» попадают только одиночные ноты и аккорды, где не слышно больше половины.');
  }
  L.push('');

  L.push('## Чистка', '');
  const removedTotal = Object.values(imp.removed).reduce((s, v) => s + v, 0);
  L.push(`Было ${st.rawNotes} нот, убрано ${removedTotal}, осталось ${st.cleanNotes} нот в ${imp.counts.hard} событиях.`, '');
  const rows = Object.entries(imp.removed).filter(([, v]) => v > 0);
  if (rows.length) {
    L.push('| причина | убрано |', '|---|---|');
    for (const [k, v] of rows) L.push(`| ${WHY[k] ?? k} | ${v} |`);
    L.push('');
    const log = made.removedLog;
    for (const x of log.slice(0, 40)) L.push(`- \`${timecode(x.t)}\` — ${x.text}`);
    if (log.length > 40) L.push(`- …и ещё ${log.length - 40}`);
    L.push('');
  }
  if (t && (t.refined || t.notFound)) {
    L.push(`Время по атакам в \`guitar.wav\`: уточнено ${t.refined} событий из ${t.refined + t.notFound}; в среднем событие сдвинулось на ${t.meanMoveMs.toFixed(1)} мс, самое большое — на ${Math.round(t.maxMoveMs)} мс.` +
      (t.soft ? ` У ${t.soft} ударов боя поверх звенящего аккорда скачка громкости нет — время взято по росту спектра (оно чуть грубее).` : '') +
      (t.notFound ? ` У ${t.notFound} событий атаки рядом не нашлось (см. сомнительные места).` : ''), '');
  } else L.push('Время нот по атакам не уточнялось.', '');

  L.push('## Уровни', '');
  const g = made.grid;
  L.push(`Сетка долей: темп ${g.bpm.toFixed(2)} BPM (в song.json ${c.bpm}), первая доля такта на ${g.barPhase.toFixed(3)} с — фаза найдена по самим атакам; на сетку восьмых легло ${Math.round(g.fit * 100)} % событий.` + (g.fit < 0.5 ? ' Это мало: «сильные доли» для easy выбраны просто по расстоянию между нотами.' : ''), '');
  L.push('- **hard** — всё, что осталось после чистки.');
  L.push(`- **medium** — от каждого аккорда оставлены тоника, квинта и октава (пауэр-корд из его же нот); между событиями не меньше ${made.params.mediumMinGap} с.`);
  L.push(`- **easy** — только события на долях, от аккорда — одна басовая нота; между событиями не меньше ${made.params.easyMinGap} с (не больше двух нот в любую секунду).`);
  L.push('- Упрощение — только удаление: каждое событие easy есть в medium, каждое событие medium есть в hard, время и ноты те же.', '');
  if (st.dirBy && Object.keys(st.dirBy).length) L.push(`Направление ударов боя (только для картинки) угадано: ${Object.entries(st.dirBy).map(([k, v]) => `по признаку «${k}» — ${v}`).join(', ')}.`, '');

  L.push('## Сомнительные места', '');
  if (!made.doubts.length) L.push('Нет.', '');
  else {
    for (const d of made.doubts.slice(0, 200)) L.push(`- \`${timecode(d.t)}\` — ${d.text}`);
    if (made.doubts.length > 200) L.push(`- …и ещё ${made.doubts.length - 200}`);
    L.push('');
  }

  L.push('## Аудио', '');
  if (r.audio) {
    const a = r.audio;
    L.push(`- \`backing.ogg\` — ${a.backingStems.length ? `сведены ${a.backingStems.map((s) => `\`${s}\``).join(', ')}` : 'тишина: других дорожек нет'}; пик после сведения ${a.backPeak.toFixed(1)} дБ${a.backGain ? `, убавлено на ${Math.abs(a.backGain).toFixed(1)} дБ, чтобы не было перегруза` : ', запас есть — громкость не трогал'}.`);
    L.push(`- \`guitar.ogg\` — гитарная дорожка; пик ${a.gtrPeak.toFixed(1)} дБ${a.gtrGain ? `, убавлено на ${Math.abs(a.gtrGain).toFixed(1)} дБ` : ''}.`);
    L.push('- Замедленные версии (ffmpeg atempo, высота не меняется): `backing-75.ogg`, `guitar-75.ogg`, `backing-50.ogg`, `guitar-50.ogg`. Времена в чарте — для 100 %; экран делит время на скорость.');
    if (a.slow) {
      const f = (x) => (x.used >= 8 ? `атаки уезжали на ${Math.round(x.biasMs)} мс — подвинуто на ${x.shiftMs >= 0 ? '+' : '−'}${Math.abs(Math.round(x.shiftMs))} мс, остаётся разброс ±${Math.round(x.spreadMs)} мс` : 'заметных атак мало — не двигал');
      L.push('  atempo размазывает атаки, поэтому каждый замедленный файл сдвинут так, чтобы атаки снова попадали на «время / скорость»:');
      for (const [k, row] of Object.entries(a.slow)) L.push(`  - ${k} %: минусовка — ${f(row.backing)}; гитара — ${f(row.guitar)}.`);
    }
    L.push('- Кодек — Opus в контейнере ogg.');
    if (a.preview) L.push('- `preview.ogg` — **проверка на слух**: слева гитара из записи, справа синтезированные ноты чарта (hard). Если чарт верный, справа слышна та же партия нота в ноту; лишняя или пропущенная нота, не та высота или сдвиг слышны сразу.');
    else if (a.previewError) L.push(`- \`preview.ogg\` не собран: ${a.previewError}`);
  } else L.push('Аудио не пересобиралось (`--skip-audio`).');
  L.push('');

  L.push('## Параметры чистки', '');
  L.push('Если превью не совпадает с гитарой — меняй параметры флагами и запускай импорт снова с `--force`.', '');
  L.push('| флаг | значение | что это |', '|---|---|---|');
  for (const [k, d] of Object.entries(PARAM_DEFS)) {
    const v = made.params[k];
    L.push(`| \`${d.flag}\` | ${v}${v !== d.value ? ` (обычно ${d.value})` : ''} | ${d.about} |`);
  }
  L.push('');
  return L.join('\n');
}
