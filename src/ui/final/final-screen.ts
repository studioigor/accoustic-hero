import '../play/play.css';
import '../chords/chords.css';
import './final.css';
import { artwork, createLobby, LEVEL_TEXT, openHelp } from './lobby';
import { openTuner } from '../tuner/tuner';
import { icon, action } from '../theme/icons';
import { h } from '../theme/dom';
import { clamp, onFrame, replayClass } from '../theme/anim';
import { ComboBadge, MicMeter, ScoreCounter, SongProgress, TunerGauge } from '../theme/hud';
import type { Stage3D, StageMode } from '../stage3d/stage3d';
import { audioContext, AudioClock, SmoothClock } from '../../audio/clock';
import { dbToMeter, LevelTap } from '../../audio/level';
import { startNoteInput, type NoteInput } from '../../audio/note-input';
import { loadConfig, saveConfig, type GameConfig } from '../../game/config';
import { LEVELS, type ChartEvent, type LevelName } from '../../game/chart';
import { HitJudge, type Judgment } from '../../game/judge';
import { ScoreKeeper } from '../../game/score';
import { weakSpots } from '../../game/weak-spots';
import { Metronome } from '../play/metronome';
import { CalibView, type CalibResult } from '../play/calib-view';
import { HINT_CLIP, HINT_QUIET, LevelWatch, inputList, loadBuffer, openMicSource, unavailableMicHint, type Source } from '../play/sources';
import { ChordLane } from '../chords/chord-lane';
import { ChordCard } from '../chords/chord-card';
import { lyricAt } from '../songs/lyrics';
import { SPEEDS, audioFiles, chordShapes, fetchSongList, listSignature, loadSong, mmss, scaleEvents, type Song, type Speed } from '../songs/song-data';
import { FinalAudio } from './final-audio';
import { getBest, putBest, starsFor } from './best';

declare global { interface Window { /** время песни, по которому нарисована лента нот: для замеров плавности */ __ahLaneTime?: number } }

type Phase = 'title' | 'menu' | 'loading' | 'play' | 'done';
type Mode = 'mic' | 'self';
interface Range { from: number; to: number }

const num = (v: number, d = 1) => v.toFixed(d).replace('.', ',');
const fmtInt = new Intl.NumberFormat('ru-RU');
const plural = new Intl.PluralRules('ru');
const noteCount = (n: number) => `${n} ${({one:'нота',few:'ноты'} as Record<string,string>)[plural.select(n)] ?? 'нот'}`;
const STAR = '★';

export function mountGame(root: HTMLElement) {
  let cfg: GameConfig = loadConfig();
  const qs = new URLSearchParams(location.search);
  const qLevel = qs.get('level') as LevelName | null;
  const qSpeed = Number(qs.get('speed')) as Speed;
  if (qLevel && LEVELS.includes(qLevel)) cfg = { ...cfg, songLevel: qLevel };
  if (SPEEDS.includes(qSpeed)) cfg = { ...cfg, songSpeed: qSpeed };

  const ac = audioContext();
  const clock = new AudioClock(ac);
  const now = () => ac.currentTime;
  const view = new SmoothClock();

  // ---------- сцена ----------
  let stage: Stage3D | undefined;
  let disposed = false;
  const mountStage = async () => {
    try {
      const { Stage3D } = await import('../stage3d/stage3d');
      if (disposed) return;
      stage = new Stage3D(root, { quality: cfg.stageQuality, clock: now });
      stage.setMode(STAGE_MODE[phase]);
      lane.look.backing = stage.quality === 'low' ? 1 : .5;
      stage.onQuality = q => { lane.look.backing = q === 'low' ? 1 : .5; if (phase === 'play') lane.resize(); };
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('has-scene')));
    } catch (e) {
      console.warn('3D-сцена недоступна, остаётся статичный фон.', e);
    }
  };
  const shade = h('div.fn-shade');
  root.append(shade);

  // ---------- лента и HUD ----------
  const lane = new ChordLane(root);
  lane.flip = cfg.flipStrings;
  lane.windowMs = cfg.hitWindowMs;
  lane.canvas.classList.add('fn-lane');
  lane.look = { trails: 3, popupTop: true, meterBottom: true, backing: 0.5 };
  const hud = h('div.ah-hud.fn-hud');
  const score = new ScoreCounter('СЧЁТ');
  const mult = h('div.pl-mult', null, 'x1');
  const combo = new ComboBadge();
  const progress = new SongProgress('');
  const mic = new MicMeter();
  const tuner = new TunerGauge();
  tuner.el.append(h('div.ah-tuner__divider'));
  const card = new ChordCard();
  const gainLayer = h('div.fn-gains');
  const pauseButton = action('utility.fn-pause', 'pause', 'Пауза', true);
  const resumeButton = action('primary.resume', 'play', 'Продолжить');
  const restartButton = action('secondary.restart', 'repeat', 'Сначала');
  const exitBtn = action('secondary.exit', 'list', 'К песням');
  const pausePanel = h('dialog.ah-panel.pause-panel', null, h('h2', null, 'Пауза'), resumeButton, restartButton, exitBtn) as HTMLDialogElement;
  root.append(pausePanel);
  const modeChip = h('div.fn-mode.is-gone');
  const lyric = h('div.fn-lyric');
  hud.append(score.el, mult, gainLayer, progress.el, mic.el, tuner.el, combo.el, card.el, modeChip, lyric, pauseButton);
  root.append(hud);

  const countEl = h('div.pl-count');
  const toast = h('div.pl-toast');
  const banner = h('div.fn-banner');
  const wipe = h('div.fn-wipe', null, h('i'), h('i'), h('i'));
  root.append(countEl, toast, banner);
  const showToast = (text: string, kind: 'gold' | 'warn') => { toast.textContent = text; toast.className = `pl-toast is-${kind}`; replayClass(toast, 'is-show'); };

  const { bar, help, cancelLoad, settings: settingsButton, titlePlay, titleTune, menuTune, menuSound, title, menu, menuBack,
    listEl, songTitle, songSub, songBest, sleeve, map, levelBtns, speedBtns, speedInfo, startBtn, selfBtn,
    calibChip, songPanel, rawPanel, count } = createLobby(root);
  const feedback = h('div.feedback', { role: 'alert' });
  root.append(feedback);
  root.addEventListener('close', () => {
    if (phase === 'menu' && !root.querySelector('dialog[open]')) scheduleAttract(400);
  }, true);
  let errorTimer = 0;
  const showError = (msg: string) => {
    feedback.textContent = msg;
    clearTimeout(errorTimer);
    errorTimer = window.setTimeout(() => { feedback.textContent = ''; }, 5000);
  };

  // ---------- результат ----------
  const result = h('div.fn-result.is-gone');
  root.append(result);

  // ---------- настройки ----------
  const devSel = h('select.fn-select', { 'aria-label': 'Микрофон' }) as HTMLSelectElement;
  const setMic = new MicMeter(16);
  const micPrompt = 'Нажми «Проверить вход» и дёрни струну.';
  const setMicHint = h('div.fn-set__hint', null, micPrompt);
  const micTest = h('button.fn-ghost.is-sm', null, 'Проверить вход');
  const calInfo = h('div.fn-set__cal');
  const calRun = h('button.ah-btn.ah-btn--gold.fn-set__calbtn', null, 'Пройти калибровку');
  const calReset = h('button.fn-ghost.is-sm', null, 'Сбросить');
  const vol = (v: number) => h('input.fn-range', { type: 'range', min: '0', max: '100', value: String(Math.round(v * 100)) }) as HTMLInputElement;
  const volBack = vol(cfg.backingVolume), volGtr = vol(cfg.guitarVolume);
  const volBackV = h('b'), volGtrV = h('b');
  const vidOff = h('input.fn-range', { type: 'range', min: '-150', max: '150', step: '5', value: String(cfg.videoOffsetMs) }) as HTMLInputElement;
  const vidOffV = h('b');
  const flipBtn = h('button.fn-toggle');
  const qualBtns = (['auto', 'high', 'medium', 'low'] as const).map((q) => h('button', { 'data-q': q }, QUALITY_TEXT[q]));
  const setClose = action('utility.close', 'close', 'Закрыть', true);
  const cv = new CalibView();
  const calBox = h('div.fn-set__calrun.is-gone', null, cv.el, h('div.fn-set__row', null, h('button.fn-ghost.is-sm.fn-cal-cancel', null, 'Отмена')));
  const settings = h('dialog.fn-settings', { 'aria-label': 'Настройки' }, h('div.fn-set.ah-panel', null,
    h('div.fn-set__head', null, h('div.fn-set__title', null, 'Настройки'), setClose),
    h('div.fn-set__grid', null,
      h('section', null, h('h3', null, 'Вход'),
        h('div.fn-set__row', null, devSel, micTest),
        h('div.fn-set__meter', null, setMic.el),
        setMicHint),
      h('section', null, h('h3', null, 'Калибровка'), calInfo,
        h('div.fn-set__row', null, calRun, calReset), calBox),
      h('section', null, h('h3', null, 'Громкость в наушниках'),
        h('label.fn-set__vol', null, h('span', null, 'Минусовка'), volBack, volBackV),
        h('label.fn-set__vol', null, h('span', null, 'Гитара из трека'), volGtr, volGtrV),
        h('div.fn-set__hint', null, 'Оставь гитару на небольшой громкости, чтобы слышать партию во время игры.')),
      h('section', null, h('h3', null, 'Картинка'),
        h('label.fn-set__vol', null, h('span', null, 'Поправка картинки'), vidOff, vidOffV),
        h('div.fn-set__row', null, h('span.fn-lbl', null, 'Струны'), flipBtn),
        h('div.fn-set__row', null, h('span.fn-lbl', null, '3D-сцена'), h('div.fn-speeds.fn-quals', null, ...qualBtns)))))) as HTMLDialogElement;
  root.append(settings, wipe);

  // ---------- состояние ----------
  const audio = new FinalAudio(ac);
  let songs: Song[] = [];
  let sel = 0;
  let signature = '';
  let events: ChartEvent[] = [];
  let END = 0;
  let phase: Phase = 'title';
  let mode: Mode = 'mic';
  let range: Range | null = null;
  let src: Source | null = null;
  let input: NoteInput | null = null;
  let metro: Metronome | null = null;
  let judge: HitJudge | null = null;
  let keeper = new ScoreKeeper();
  let songZero = 0;
  let playOffset = 0;
  let countIn: { t: number; text: string }[] = [];
  let nextCount = 0;
  let runId = 0;
  let milestone = 0;
  let settingsOpen = false;
  let testSrc: Source | null = null;
  // музыка в меню: кусок минусовки выбранной песни, лента едет под неё
  let attract: { zero: number; offset: number; slug: string } | null = null;
  let attractTimer = 0;
  let previewId = 0;
  let muted = qs.has('mute');
  let micRequest = 0;
  const judgments: Judgment[] = [];
  const watch = new LevelWatch();
  const bufCache = new Map<string, Promise<AudioBuffer>>();
  const bufSizes = new Map<string, number>();
  const evict = () => {
    const oldest = bufCache.keys().next().value!;
    bufCache.delete(oldest); bufSizes.delete(oldest);
  };
  // Декодированная пара дорожек на половинной скорости занимает десятки мегабайт.
  const buffer = (url: string) => {
    let p = bufCache.get(url);
    if (!p) {
      if (bufCache.size >= 4) evict();
      p = loadBuffer(ac, url);
      bufCache.set(url, p);
      p.then(buf => {
        if (bufCache.get(url) !== p) return;
        bufSizes.set(url, buf.length * buf.numberOfChannels * 4);
        while (bufCache.size > 1 && [...bufSizes.values()].reduce((a,b) => a + b, 0) > 96 * 1024 ** 2) evict();
      }, () => { if (bufCache.get(url) === p) bufCache.delete(url); });
    } else {
      bufCache.delete(url); bufCache.set(url, p);
    }
    return p;
  };

  const cur = (): Song | undefined => songs[sel];
  const speedK = () => 100 / cfg.songSpeed;
  const outLat = () => Math.min(0.2, clock.outputLatency());
  // поправка калибровки — только для микрофона: стем идёт в детектор напрямую, задержки входа у него нет
  const inOff = () => (src?.kind === 'mic' ? cfg.inputOffsetMs / 1000 : 0);
  const songTimeOf = (ctxT: number) => ctxT - songZero - inOff();
  const save = (patch: Partial<GameConfig>) => { cfg = { ...cfg, ...patch }; saveConfig(cfg); };

  // ---------- фазы и переходы ----------
  const STAGE_MODE: Record<Phase, StageMode> = { title: 'title', menu: 'menu', loading: 'menu', play: 'play', done: 'result' };
  const setPhase = (p: Phase, withWipe = false) => {
    const was = phase;
    phase = p;
    const live = p === 'play';
    const inMenu = p === 'menu' || p === 'loading';
    root.dataset.phase = p;
    if (!live) {
      lyric.textContent = '';
      countEl.classList.remove('is-show');
      banner.classList.remove('is-show');
      toast.classList.remove('is-show');
    }
    if (withWipe && was !== p) replayClass(wipe, 'is-run');
    stage?.setMode(STAGE_MODE[p]);
    if (live) requestAnimationFrame(fit);
    if (p === 'loading') cancelLoad.focus();
    title.hidden = p !== 'title';
    menu.hidden = !inMenu;
    bar.hidden = !inMenu && p !== 'title';
    bar.inert = menu.inert = p === 'loading';
    hud.hidden = lane.canvas.hidden = !live;
    result.classList.toggle('is-gone', p !== 'done');
    lane.showMeter = live;
    lane.showPopups = live;
    modeChip.classList.toggle('is-gone', !live || mode === 'mic');
  };

  // ---------- заставка ----------
  const toMenu = (fromGame = false) => {
    teardown();
    if (fromGame) audio.fadeOut(0.35);
    stage?.setTempo(null);
    range = null; mode = 'mic';
    setPhase('menu', true);
    if (songs.length) { paintList(); paintSelected(); }
    card.set(null, null);
    stage?.setEnergy(0);
    if (!signature) loadCatalog();
    requestAnimationFrame(fit);
    scheduleAttract(600);
  };
  cancelLoad.onclick = () => toMenu(true);
  titlePlay.addEventListener('click', () => { ac.resume(); toMenu(); });
  const openTune = () => { stopAttract(); openTuner(root, cfg); };
  titleTune.onclick = menuTune.onclick = openTune;
  help.onclick = () => { stopAttract(); openHelp(root); };
  const soundIcon = () => {
    menuSound.replaceChildren(icon(muted ? 'mute' : 'sound'));
    menuSound.setAttribute('aria-pressed', String(!muted));
  };
  menuSound.onclick = () => {
    muted = !muted;
    soundIcon();
    if (muted) stopAttract();
    else { ac.resume(); scheduleAttract(50); }
  };
  soundIcon();

  // ---------- меню: отрисовка ----------
  const fit = () => {
    if (phase === 'play') lane.resize();
    if (phase === 'menu') map.resize();
  };

  const useEvents = () => {
    const s = cur();
    const speed = cfg.songSpeed;
    const all = s?.chart ? scaleEvents(s.chart.levels[cfg.songLevel], speed) : [];
    // Не дублируем ноты на общей границе соседних фрагментов.
    const section = range;
    events = section ? all.filter(e => e.t >= section.from - 1e-6 && e.t < section.to - 1e-6) : all;
    END = s ? Math.min(s.duration * speedK(), range ? range.to + 2 : Infinity) : 0;
    lane.reset(events);
    lane.setTempo(s?.chart?.bpm ?? 0, s?.chart?.offsetMs ?? 0, speed);
    const shapes = s?.chart && chordShapes(s.chart, cfg.songLevel);
    card.shapeOf = shapes ? name => shapes.get(name) : null;
    progress.setTitle(s?.title ?? '');
  };

  const paintStars = (el: Element, n: number) => {
    el.replaceChildren(...[1, 2, 3, 4, 5].map((k) => h(`i${k <= n ? '.is-on' : ''}`, null, STAR)));
  };

  const paintLevels = (pop = false) => {
    const s = cur();
    levelBtns.forEach((b) => {
      const l = b.dataset.l as LevelName;
      b.classList.toggle('is-on', l === cfg.songLevel);
      b.querySelector('.fn-level__n')!.textContent = s?.stats ? noteCount(s.stats[l].notes) : '';
      b.setAttribute('aria-pressed', String(l === cfg.songLevel));
    });
    if (!s?.chart) return;
    const best = getBest(s.slug, cfg.songLevel);
    songBest.replaceChildren(icon('record'), best ? `Рекорд · ${fmtInt.format(best.score)} · ${Math.round(best.acc * 100)}% · ×${best.combo}` : 'Нет рекорда');
    if (pop) replayClass(songBest, 'is-pop');
    map.setLevel(cfg.songLevel, performance.now() / 1000);
  };

  const paintSpeed = (pop = false) => {
    const s = cur();
    speedBtns.forEach(b => {
      const selected = Number(b.dataset.s) === cfg.songSpeed;
      b.classList.toggle('is-on', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    if (!s?.bpm) return;
    const bpm = s.bpm * cfg.songSpeed / 100;
    speedInfo.textContent = `${Math.round(bpm)} BPM · ${mmss(s.duration * speedK())}`;
    if (pop) replayClass(speedInfo, 'is-pop');
  };

  const paintCalib = () => {
    const cal = cfg.inputOffsetMs !== 0;
    calibChip.className = `fn-calchip${cal ? ' is-ok' : ' is-warn'}`;
    calibChip.textContent = cal ? `✓ Калибровка ${cfg.inputOffsetMs >= 0 ? '+' : '−'}${Math.abs(Math.round(cfg.inputOffsetMs))} мс` : 'Калибровка микрофона →';
    calInfo.replaceChildren(cal
      ? h('span', null, 'Звук с микрофона приходит ', h('b', null, `${cfg.inputOffsetMs >= 0 ? 'позже' : 'раньше'} на ${Math.abs(Math.round(cfg.inputOffsetMs))} мс`), ' — игра это учитывает.')
      : h('span', null, 'Сыграй 16 нот под метроном, чтобы компенсировать задержку микрофона.'));
  };

  const paintSelected = () => {
    const s = cur();
    const rows = [...listEl.children] as HTMLElement[];
    rows.forEach((r, i) => {
      r.classList.toggle('is-sel', i === sel);
      r.setAttribute('aria-pressed', String(i === sel));
    });
    const row = rows[sel];
    if (row && !menu.hidden) {
      if (row.offsetLeft < listEl.scrollLeft || row.offsetLeft + row.offsetWidth > listEl.scrollLeft + listEl.clientWidth) {
        listEl.scrollLeft = row.offsetLeft;
      }
      const y = row.offsetTop;
      if (y < listEl.scrollTop) listEl.scrollTop = y;
      if (y + row.offsetHeight > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = y + row.offsetHeight - listEl.clientHeight;
    }
    if (!s) {
      songPanel.classList.add('is-gone'); rawPanel.classList.remove('is-gone');
      rawPanel.replaceChildren(h('div.fn-raw__badge', null, 'Песен пока нет'), h('div.fn-raw__text', null, import.meta.env.DEV ? 'Положи папку песни в songs/ — формат в songs/README.md' : 'Попробуй обновить страницу.'));
      return;
    }
    const ok = !!s.chart;
    songPanel.classList.toggle('is-gone', !ok);
    rawPanel.classList.toggle('is-gone', ok);
    sleeve.src = artwork(s);
    if (ok) {
      songTitle.textContent = s.title;
      replayClass(songPanel, 'is-in');
      songSub.textContent = s.genre || 'Акустика';
      map.setSong(s.chart, s.duration, cfg.songLevel, performance.now() / 1000);
    } else if (import.meta.env.PROD) {
      const retry = action('secondary', 'repeat', 'Повторить');
      retry.onclick = async () => {
        retry.disabled = true;
        const song = await loadSong(s);
        if (phase !== 'menu' || cur() !== s) return;
        songs[sel] = song;
        paintList();
        paintSelected();
        if (song.chart) scheduleAttract(250);
      };
      rawPanel.replaceChildren(
        h('div.fn-raw__title', null, s.title),
        h('div.fn-raw__text', null, 'Не удалось загрузить ноты. Проверь подключение и попробуй ещё раз.'),
        retry);
    } else {
      const cmd = `npm run import-song -- songs/${s.slug}`;
      const copy = h('button.fn-cmd', { title: 'скопировать' }, h('code', null, cmd), h('span', null, '⧉'));
      copy.addEventListener('click', () => { navigator.clipboard?.writeText(cmd).catch(() => {}); replayClass(copy, 'is-copied'); });
      rawPanel.replaceChildren(
        h('div.fn-raw__title', null, s.title),
        h('div.fn-raw__badge', null, s.problem ? 'Чарт не читается' : 'Ещё не импортирована'),
        h('div.fn-raw__text', null, s.problem ?? 'Импортируй песню из терминала в папке игры.'),
        copy);
      replayClass(rawPanel, 'is-in');
    }
    paintLevels(); paintSpeed();
    useEvents();
  };

  const paintList = (fresh: Set<string> = new Set()) => {
    listEl.replaceChildren(...songs.map((s, i) => {
      const cover = h('img.fn-cover', { alt: '', src: artwork(s) });
      const best = Math.max(0, ...LEVELS.map((l) => getBest(s.slug, l)?.stars ?? 0));
      const stars = h('span.fn-row__stars');
      paintStars(stars, best);
      const meta = s.chart ? `${s.bpm} BPM · ${mmss(s.duration)}` : import.meta.env.PROD ? 'Не удалось загрузить' : s.problem ? 'chart.json с ошибкой' : 'нужен импорт';
      const row = h(`button.fn-row${s.chart ? '' : '.is-raw'}${fresh.has(s.slug) ? '.is-new' : ''}`, { 'data-slug': s.slug },
        h('span.fn-index', null, String(i + 1).padStart(2,'0')), cover, h('span.fn-row__main', null, h('b', null, s.title), h('span', null, meta)), s.chart ? stars : import.meta.env.DEV ? h('span.fn-chip', null, 'импорт') : null);
      row.style.animationDelay = `${i * 40}ms`;
      row.addEventListener('click', () => select(i));
      row.addEventListener('dblclick', () => { select(i); begin('mic'); });
      return row;
    }));
    count.textContent = String(songs.length).padStart(2, '0');
  };

  const select = (i: number) => {
    if (!songs.length) return;
    const was = sel;
    sel = (i + songs.length) % songs.length;
    paintSelected();
    if (was !== sel || !attract) {
      if (!muted) ac.resume().catch(() => {});
      stopAttract(.15); scheduleAttract(350);
    }
  };

  const refresh = async (first = false) => {
    const list = await fetchSongList();
    const sig = listSignature(list);
    if (sig === signature) return;
    const before = new Map(songs.map((s) => [s.slug, s]));
    const keep = cur()?.slug ?? qs.get('song') ?? '';
    const next = await Promise.all(list.map(loadSong));
    if (import.meta.env.DEV) next.sort((a, b) => Number(!!b.chart) - Number(!!a.chart));
    const fresh = new Set(first ? [] : next.filter((s) => !before.has(s.slug) || (!!s.chart && !before.get(s.slug)!.chart)).map((s) => s.slug));
    signature = sig; songs = next;
    paintList(fresh);
    const freshOne = next.findIndex((s) => fresh.has(s.slug));
    sel = Math.max(0, freshOne >= 0 ? freshOne : next.findIndex((s) => s.slug === keep));
    paintSelected();
    requestAnimationFrame(fit);
    if (fresh.size && !first) {
      const s = next.find((x) => fresh.has(x.slug))!;
      showToast(s.chart ? `В ИГРЕ: ${s.title}` : `НОВАЯ ПАПКА: ${s.slug}`, 'gold');
      stage?.hit({ grade: 'perfect', strings: [1, 2, 3, 4, 5, 6], chord: true, combo: 0, multiplier: 1 });
    }
  };
  let catalogPending = false;
  const loadCatalog = async () => {
    if (catalogPending) return;
    catalogPending = true;
    rawPanel.classList.remove('is-gone');
    songPanel.classList.add('is-gone');
    rawPanel.textContent = 'Загружаем песни…';
    try {
      await refresh(true);
      if (phase === 'menu') scheduleAttract(250);
    } catch {
      const retry = action('secondary', 'repeat', 'Повторить');
      retry.onclick = loadCatalog;
      rawPanel.replaceChildren('Не удалось загрузить песни. Проверь подключение.', retry);
    } finally { catalogPending = false; }
  };
  const poll = import.meta.env.DEV && setInterval(() => { if (phase === 'menu' && !catalogPending) refresh().catch(() => {}); }, 3000);

  // ---------- музыка в меню ----------
  const stopAttract = (fade = 0.35) => {
    previewId++;
    clearTimeout(attractTimer);
    map.setHead(-1);
    menu.classList.remove('playing');
    if (attract) { attract = null; audio.fadeOut(fade); stage?.setTempo(null); }
  };
  const scheduleAttract = (delay: number, keepPosition = false) => {
    clearTimeout(attractTimer);
    const request = ++previewId;
    if (muted || settingsOpen || root.querySelector('dialog[open]')) return;
    attractTimer = window.setTimeout(async () => {
      const s = cur();
      if (document.hidden || phase !== 'menu' || !s?.chart || ac.state !== 'running') return;
      const level = cfg.songLevel;
      const files = audioFiles(s.chart, s.slug, 100, level);
      if (!files.backing) return;
      const my = runId;
      try {
        const [back, gtr] = await Promise.all([buffer(files.backing), files.guitar ? buffer(files.guitar) : null]);
        if (request !== previewId || my !== runId || phase !== 'menu' || cur() !== s || level !== cfg.songLevel) return;
        if (keepPosition && attract?.slug === s.slug && gtr) {
          audio.switchGuitar(gtr, attract.zero - attract.offset);
          return;
        }
        if (attract) audio.stop();
        // с первой ноты гитары минус пара секунд — сразу узнаётся песня
        const offset = Math.max(0, (s.chart.levels[level][0]?.t ?? 0) - 1.5);
        audio.prepare(back, gtr);
        const at = now() + 0.08;
        audio.backGain.gain.value = cfg.backingVolume * 0.7;
        audio.guitarGain.gain.value = Math.max(0.5, cfg.guitarVolume) * 0.7;
        audio.fadeIn(at, 0.8);
        audio.start(at, offset);
        attract = { zero: at, offset, slug: s.slug };
        stage?.setTempo(s.bpm ?? null, at - offset + (s.chart.offsetMs ?? 0) / 1000);
        menu.classList.add('playing');
      } catch { /* нет аудио — меню без музыки */ }
    }, delay);
  };

  levelBtns.forEach((b) => b.addEventListener('click', () => {
    save({ songLevel: b.dataset.l as LevelName }); paintLevels(true); useEvents();
    scheduleAttract(100, true);
    replayClass(b, 'is-press');
  }));
  speedBtns.forEach((b) => b.addEventListener('click', () => {
    save({ songSpeed: Number(b.dataset.s) as Speed }); paintSpeed(true); if (!attract) useEvents();
    replayClass(b, 'is-press');
  }));
  menuBack.addEventListener('click', () => { stopAttract(); setPhase('title', true); });
  settingsButton.addEventListener('click', () => openSettings());
  calibChip.addEventListener('click', () => { openSettings(); setTimeout(() => calRun.focus(), 50); });

  // ---------- игра ----------
  const teardown = () => {
    runId++; previewId++;
    clearTimeout(attractTimer); attract = null;
    input?.stop(); input = null; src?.stop(); src = null;
    metro?.dispose(); metro = null; cv.cancel();
  };

  const attach = (s: Source) => {
    src = s;
    input = startNoteInput(ac, s.node, {}, { queue: true });
    // «не распознаём, а проверяем»: поток знает, какие ноты и аккорды игра ждёт рядом с атакой
    input.setExpect((t) => (phase === 'play' && judge ? judge.expected(songTimeOf(t)) : null));
    input.setExpectChords((t) => (phase === 'play' && judge ? judge.expectedChords(songTimeOf(t)) : null));
  };

  const applyVolumes = () => {
    const t = now();
    audio.backGain.gain.setTargetAtTime(cfg.backingVolume, t, 0.03);
    audio.guitarGain.gain.setTargetAtTime(mode === 'mic' ? cfg.guitarVolume : Math.max(0.85, cfg.guitarVolume), t, 0.03);
  };

  const resetGame = () => {
    judge = new HitJudge(events, { ...cfg, chordLevel: cfg.songLevel });
    keeper = new ScoreKeeper();
    lane.reset(events);
    lane.flip = cfg.flipStrings; lane.windowMs = cfg.hitWindowMs;
    score.set(0, false); combo.set(0); mult.textContent = 'x1'; mult.className = 'pl-mult';
    judgments.length = 0;
    milestone = 0;
    stage?.setEnergy(0);
  };

  /** Песня стартует: zero — ноль песни по часам AudioContext; offset — с какой секунды песни (повтор куска). */
  const play = (zero: number, offset = 0) => {
    resetGame();
    songZero = zero - offset;
    playOffset = offset;
    tuner.set(null, null);
    audio.fadeIn(now());
    audio.start(zero, offset);
    applyVolumes();
    setPhase('play', true);
    const s = cur()!;
    stage?.setTempo((s.bpm ?? 100) * cfg.songSpeed / 100, songZero + (s.chart?.offsetMs ?? 0) / 1000 * speedK());
    modeChip.textContent = mode === 'self' ? 'Демо · Без гитары' : '';
    banner.replaceChildren(h('b', null, s.title), h('span', { class: `is-${cfg.songLevel}` }, range ? `ФРАГМЕНТ ${mmss(range.from)}–${mmss(range.to)}` : `${LEVEL_TEXT[cfg.songLevel].toUpperCase()} · ${cfg.songSpeed}%`));
    replayClass(banner, 'is-show');
    const q = 60 / ((s.bpm ?? 100) * cfg.songSpeed / 100);
    const first = events[0]?.t ?? 0;
    countIn = [4, 3, 2, 1].map((k) => ({ t: songZero + first - k * q, text: k > 1 ? String(k - 1) : 'GO!' })).filter((c) => c.t > now() + 0.05);
    nextCount = 0;
    const clicks = countIn.map((c) => c.t).filter((t) => t < zero - 0.02);
    if (clicks.length) { metro ??= new Metronome(ac, 0.22); metro.schedule(clicks); }
  };

  const begin = async (m: Mode, r: Range | null = null) => {
    const s = cur();
    if (!s?.chart || phase === 'loading') return;
    stopAttract(0.15);
    teardown(); audio.stop();
    const my = runId;
    mode = m; feedback.textContent = '';
    range = r;
    setPhase('loading');
    try {
      await ac.resume();
      if (my !== runId) return;
      const files = audioFiles(s.chart, s.slug, cfg.songSpeed, cfg.songLevel);
      if (files.missing) throw new Error(`у песни нет аудио на ${cfg.songSpeed}% — перезапусти импорт`);
      const [back, gtr] = await Promise.all([
        files.backing ? buffer(files.backing) : null,
        files.guitar ? buffer(files.guitar) : null,
        sceneReady
      ]);
      if (my !== runId) return;
      useEvents();
      lane.flip = cfg.flipStrings;
      lane.warm();
      const offset = r ? Math.max(0, (events[0]?.t ?? r.from) - 3.2) : 0;
      const beat = 60 / ((s.bpm ?? 100) * cfg.songSpeed / 100);
      const lead = Math.max(0.6, Math.max(3.2, 4 * beat + 0.35) - ((events[0]?.t ?? 3) - offset));
      if (m === 'self') {
        if (!gtr) throw new Error('у песни нет guitar.ogg');
        audio.prepare(back, gtr);
        const node = audio.guitar!;
        const tap = new LevelTap(ac, node);
        attach({ kind: 'file', node, t0: now() + lead, label: 'guitar.ogg', tap, stop() { tap.analyser.disconnect(); } });
      } else {
        const source = await openMicSource(cfg.inputDeviceId || undefined);
        if (my !== runId) { source.stop(); return; }
        audio.prepare(back, gtr);
        attach(source);
      }
      await input?.ready;
      if (my !== runId) return;
      play(now() + lead, offset);
      if (document.hidden) pause();
    } catch (e) {
      if (my !== runId) return;
      audio.stop(); toMenu();
      const unavailable = m === 'mic' && unavailableMicHint(e);
      if (unavailable) return showError(unavailable);
      const message = e instanceof Error ? e.message : String(e);
      showError(m === 'mic' && /microphone|микрофон|permission|device|allowed/i.test(message)
        ? 'Нет доступа к микрофону. Проверь вход в настройках или выбери «Без гитары».'
        : 'Не удалось начать игру. ' + message);
    }
  };

  startBtn.onclick = () => begin('mic');
  selfBtn.onclick = () => begin('self');

  // AudioContext — единые часы дорожек и судьи. При паузе оба замирают одновременно.
  const pause = () => {
    if (phase !== 'play' || pausePanel.open) return;
    pausePanel.showModal();
    ac.suspend();
  };
  const resume = () => { pausePanel.close(); ac.resume(); };
  pauseButton.onclick = pause;
  resumeButton.onclick = resume;
  pausePanel.oncancel = e => { e.preventDefault(); resume(); };
  restartButton.onclick = () => { resume(); begin(mode, range); };
  exitBtn.onclick = () => { resume(); toMenu(true); };
  const onVisibility = () => {
    if (document.hidden) { pause(); stopAttract(.2); }
    else if (phase === 'menu') scheduleAttract(400);
  };
  document.addEventListener('visibilitychange', onVisibility);

  // ---------- решения судьи → картинка и сцена ----------
  const flyGain = (n: number, perfect: boolean) => {
    const el = h(`span.fn-gain${perfect ? '.is-perfect' : ''}`, null, `+${n}`);
    el.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 40)}px`);
    gainLayer.append(el);
    setTimeout(() => el.remove(), 900);
  };

  const onJudgment = (j: Judgment) => {
    const t = performance.now() / 1000;
    lane.judge(j, t);
    const before = keeper.multiplier;
    const { gained } = keeper.apply(j);
    judgments.push(j);
    score.set(keeper.score);
    combo.set(keeper.combo);
    if (keeper.multiplier !== before) {
      mult.textContent = `x${keeper.multiplier}`; mult.className = `pl-mult is-x${keeper.multiplier}`; replayClass(mult, 'is-pop');
      if (keeper.multiplier > before && keeper.combo % 10 !== 0) { banner.replaceChildren(h('b.is-mult', null, `МНОЖИТЕЛЬ x${keeper.multiplier}`)); replayClass(banner, 'is-show'); }
    }
    const ev = j.event;
    if (ev.notes.length > 1 || ev.name) {
      const found = new Set(j.chord?.found ?? (j.hit ? ev.notes.map((n) => n.midi) : []));
      card.flash(j.hit, ev.notes.filter((n) => found.has(n.midi)).map((n) => n.string), ev.notes.map((n) => n.string));
    }
    stage?.setEnergy(clamp(keeper.combo / 40, 0, 1));
    if (j.hit) {
      if (gained > 0) flyGain(gained, j.grade === 'perfect');
      stage?.hit({ grade: j.grade as 'perfect' | 'good', strings: ev.notes.map((n) => n.string), chord: ev.notes.length > 1, combo: keeper.combo, multiplier: keeper.multiplier });
      const k = Math.floor(keeper.combo / 10);
      if (k > milestone) {
        milestone = k;
        stage?.combo(keeper.combo);
        showToast(`COMBO ${keeper.combo}!`, 'gold');
        replayClass(root, 'is-kick');
        for (let s = 1; s <= 6; s++) setTimeout(() => lane.sparks.emit(lane.L.hitX, lane.L.top + (s - 1) * lane.L.gap, 22, 42, 1.25), s * 35);
      }
    } else {
      if (keeper.combo === 0) milestone = 0;
      stage?.miss(j.grade === 'wrong');
      replayClass(lane.canvas, 'is-miss');
    }
  };

  const currentChord = (songT: number) => {
    const i = events.findIndex((e) => e.t + Math.min(e.dur, 0.25) > songT - 0.12);
    if (i < 0) return { cur: null, next: null };
    const ev = events[i];
    const c = ev.name && ev.t - songT < 4 ? ev.name : null;
    let next: string | null = null;
    if (c) for (let k = i + 1; k < events.length && events[k].t - ev.t < 12; k++) if (events[k].name && events[k].name !== c) { next = events[k].name!; break; }
    return { cur: c, next };
  };

  // ---------- результат ----------
  const finish = () => {
    setPhase('done', false);
    for (const j of judge?.finish(songTimeOf(now())) ?? []) onJudgment(j);
    metro?.stop();
    const st = keeper.stats();
    const s = cur()!;
    const weak = weakSpots(events, judgments, { bpm: (s.bpm ?? 100) * cfg.songSpeed / 100, end: END, calibrated: cfg.inputOffsetMs !== 0 || mode !== 'mic' });
    teardown(); audio.fadeOut(.25);
    const acc = st.judged ? st.hits / st.judged : 0;
    const stars = starsFor(acc);
    const record = !range && mode === 'mic' && st.hits > 0 && putBest(s.slug, cfg.songLevel, { score: keeper.score, acc, stars, combo: keeper.maxCombo });
    stage?.finale(acc);
    renderResult(s, st, acc, stars, record, weak);
    result.classList.remove('is-gone');
    if (acc >= 0.9) for (let k = 1; k <= 6; k++) setTimeout(() => lane.sparks.emit(lane.L.hitX, lane.L.top + (k - 1) * lane.L.gap, 26, 42, 1.3), k * 60);
  };

  const renderResult = (s: Song, st: ReturnType<ScoreKeeper['stats']>, acc: number, stars: number, record: boolean, weak: ReturnType<typeof weakSpots>) => {
    const pct = Math.round(acc * 100);
    const circ = 2 * Math.PI * 70;
    const ring = h('div.fn-res__ring', { html: `<svg viewBox="0 0 160 160"><defs><linearGradient id="fnRing" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff0a8"/><stop offset=".5" stop-color="#ffc93d"/><stop offset="1" stop-color="#ff9a1f"/></linearGradient></defs><circle cx="80" cy="80" r="70" class="bg"/><circle cx="80" cy="80" r="70" class="fg" style="stroke-dasharray:${circ};stroke-dashoffset:${circ}"/></svg>` },
      h('div.fn-res__acc', null, h('b', null, '0'), h('span', null, '%')));
    const counters: { el: HTMLElement; to: number; fmt: (v: number) => string }[] = [];
    const stat = (k: string, v: number, fmt: (v: number) => string = (x) => String(Math.round(x)), cls = '') => {
      const b = h('b', null, fmt(0));
      counters.push({ el: b, to: v, fmt });
      return h(`div.fn-res__stat${cls}`, null, b, h('span', null, k));
    };
    const starsEl = h('div.fn-res__stars', null, ...[1, 2, 3, 4, 5].map((k) => h(`i${k <= stars ? '.is-on' : ''}`, { style: { animationDelay: `${700 + k * 160}ms` } }, STAR)));
    // полоса песни: кусок за куском, высота — сколько засчитано, красные — слабые
    const maxT = Math.max(1, ...weak.sections.map((x) => x.total));
    const strip = h('div.fn-res__strip', null, ...weak.sections.map((sec, i) => {
      const weakOne = weak.spots.some((w) => w.kind === 'section' && w.start === sec.start);
      const bar = h(`button.fn-res__bar${weakOne ? '.is-weak' : sec.acc >= 0.95 ? '.is-clean' : ''}`, { title: `${mmss(sec.start)}–${mmss(sec.end)} · ${sec.hits} из ${sec.total}` },
        h('i', { style: { height: `${Math.round(18 + 82 * (sec.total ? sec.acc : 0))}%`, animationDelay: `${600 + i * 60}ms`, opacity: String(0.45 + 0.55 * (sec.total / maxT)) } }));
      if (sec.total) bar.addEventListener('click', () => practice(sec.start, sec.end));
      else bar.setAttribute('disabled', '');
      return bar;
    }));
    const spotEls = weak.spots.length
      ? weak.spots.map((w, i) => {
        const el = h(`button.fn-spot.is-${w.kind}`, { style: { animationDelay: `${1300 + i * 120}ms` } }, h('span', null, SPOT_ICON[w.kind]), w.text, w.kind === 'section' ? h('em', null, '↻ повторить') : null);
        if (w.kind === 'section') el.addEventListener('click', () => practice(w.start!, w.end!));
        else el.setAttribute('disabled', '');
        return el;
      })
      : [h('div.fn-spot.is-clean', { style: { animationDelay: '1300ms' } }, h('span', null, '✓'), 'Слабых мест не нашлось')];
    const tryMic = mode === 'self' && !range ? action('primary', 'mic', 'Сыграть с микрофоном') : null;
    const again = action(tryMic ? 'secondary' : 'primary', 'repeat', range ? 'Повторить фрагмент' : 'Ещё раз');
    const advice = mode === 'self' ? 'Выбери столбик на графике, чтобы послушать этот фрагмент ещё раз.'
      : acc === 1 && cfg.songLevel === 'hard' ? (cfg.songSpeed < 100 ? 'Все ноты на месте! Попробуй увеличить скорость.' : 'Чистое исполнение на максимальной сложности!')
      : weak.advice;
    const back = action('secondary', 'list', 'К песням');
    const full = range ? action('secondary', 'play', 'Вся песня') : null;
    result.replaceChildren(h('div.fn-res.ah-panel', null,
      h('div.fn-res__head', null,
        h('div.fn-res__title', null, mode === 'self' ? 'КОНЕЦ ДЕМО' : range ? 'ФРАГМЕНТ СЫГРАН' : pct >= 90 ? 'ПЕСНЯ ПРОЙДЕНА!' : pct >= 60 ? 'НЕПЛОХО!' : 'ЕЩЁ РАЗОК'),
        h('div.fn-res__song', null, `${s.title} · ${LEVEL_TEXT[cfg.songLevel]} · ${cfg.songSpeed}%${range ? ` · фрагмент ${mmss(range.from)}–${mmss(range.to)}` : ''}`),
        starsEl,
        record ? h('div.fn-res__record', null, 'НОВЫЙ РЕКОРД') : null),
      h('div.fn-res__body', null,
        ring,
        h('div.fn-res__stats', null,
          stat('очки', keeper.score, (v) => fmtInt.format(Math.round(v)), '.is-gold'),
          stat('макс. комбо', keeper.maxCombo, (v) => `x${Math.round(v)}`),
          stat('засчитано', st.hits, (v) => `${Math.round(v)}/${events.length}`),
          stat('perfect', st.perfect),
          stat('не та нота', st.wrong),
          stat('пропущено', st.misses))),
      h('div.fn-res__weak', null,
        h('div.fn-res__lbl', null, h('span', null, 'Слабые места'), h('span.fn-res__lblr', null, st.hits ? `средняя ошибка ${st.meanMs >= 0 ? '+' : '−'}${num(Math.abs(st.meanMs))} мс` : '')),
        strip,
        h('div.fn-res__spots', null, ...spotEls),
        h('div.fn-res__advice', null, advice)),
      h('div.fn-res__btns', null, tryMic, again, full, back)));
    requestAnimationFrame(() => requestAnimationFrame(() => { (ring.querySelector('.fg') as SVGCircleElement).style.strokeDashoffset = String(circ * (1 - acc)); }));
    const accEl = ring.querySelector('b')!;
    const t0 = performance.now();
    const tick = () => {
      const k = Math.min(1, (performance.now() - t0) / 1300), e = 1 - Math.pow(1 - k, 3);
      accEl.textContent = String(Math.round(pct * e));
      counters.forEach((c, i) => { const ki = clamp((performance.now() - t0 - 150 - i * 90) / 1000, 0, 1); c.el.textContent = c.fmt(c.to * (1 - Math.pow(1 - ki, 3))); });
      if (k < 1 || counters.some((_, i) => performance.now() - t0 - 150 - i * 90 < 1000)) requestAnimationFrame(tick);
    };
    tick();
    const m = mode, rr = range;
    tryMic?.addEventListener('click', () => begin('mic'));
    again.addEventListener('click', () => { audio.stop(); begin(m, rr); });
    full?.addEventListener('click', () => { audio.stop(); begin(m, null); });
    back.addEventListener('click', () => toMenu(true));
  };

  /** Повтор слабого куска: те же ноты, музыка с пары секунд раньше, на 75 %, если играли на 100. */
  const practice = (from: number, to: number) => {
    audio.stop();
    const k = cfg.songSpeed / 100; // время куска — на текущей скорости; храним в секундах на 100 %
    const f100 = from * k, t100 = to * k;
    if (mode === 'mic' && cfg.songSpeed === 100) save({ songSpeed: 75 });
    const k2 = 100 / cfg.songSpeed;
    begin(mode, { from: f100 * k2, to: t100 * k2 });
  };

  // ---------- настройки ----------
  const paintSettings = () => {
    volBackV.textContent = `${volBack.value}%`; volGtrV.textContent = `${volGtr.value}%`;
    const v = Number(vidOff.value);
    vidOffV.textContent = `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)} мс`;
    flipBtn.textContent = cfg.flipStrings ? '6-я сверху' : '1-я сверху (как в табах)';
    flipBtn.classList.toggle('is-on', cfg.flipStrings);
    qualBtns.forEach((b) => b.classList.toggle('is-on', b.dataset.q === cfg.stageQuality));
    paintCalib();
  };
  const fillDevices = async () => {
    const list = (await inputList()).filter(d => d.deviceId);
    devSel.replaceChildren(h('option', { value: '' }, 'Вход по умолчанию'), ...list.map((d, i) => h('option', { value: d.deviceId }, d.label || `вход ${i + 1}`)));
    if (cfg.inputDeviceId && !list.some(d => d.deviceId === cfg.inputDeviceId)) {
      devSel.append(h('option', { value: cfg.inputDeviceId, disabled: true }, 'Сохранённый вход (нет в списке)'));
    }
    devSel.value = cfg.inputDeviceId ?? '';
  };
  const stopTest = () => { micRequest++; testSrc?.stop(); testSrc = null; setMic.off(); micTest.textContent = 'Проверить вход'; };
  const openSettings = () => {
    settingsOpen = true; stopAttract();
    settings.showModal();
    paintSettings();
    fillDevices().catch(() => {});
  };
  const closeSettings = () => {
    if (!settingsOpen) return;
    teardown();
    settingsOpen = false;
    settings.close();
    stopTest(); closeCalibOverlay();
    paintSelected();
  };
  settings.oncancel = e => { e.preventDefault(); closeSettings(); };
  setClose.addEventListener('click', closeSettings);
  settings.addEventListener('click', (e) => { if (e.target === settings) closeSettings(); });
  devSel.addEventListener('change', async () => {
    save({ inputDeviceId: devSel.value });
    setMicHint.textContent = micPrompt;
    paintCalib();
    if (testSrc) { stopTest(); micTest.click(); }
    else stopTest();
  });
  micTest.addEventListener('click', async () => {
    if (testSrc) { stopTest(); return; }
    const id = ++micRequest;
    try {
      await ac.resume();
      if (id !== micRequest || !settingsOpen) return;
      const mic = await openMicSource(cfg.inputDeviceId || undefined);
      if (id !== micRequest || !settingsOpen) { mic.stop(); return; }
      testSrc = mic;
      micTest.textContent = '■ Стоп';
      fillDevices().catch(() => {});
    } catch (e) {
      if (id === micRequest && settingsOpen) setMicHint.textContent = unavailableMicHint(e) ?? 'Нет доступа к микрофону — разреши в браузере.';
    }
  });
  volBack.addEventListener('input', () => { save({ backingVolume: Number(volBack.value) / 100 }); paintSettings(); applyVolumes(); });
  volGtr.addEventListener('input', () => { save({ guitarVolume: Number(volGtr.value) / 100 }); paintSettings(); applyVolumes(); });
  vidOff.addEventListener('input', () => { save({ videoOffsetMs: Number(vidOff.value) }); paintSettings(); });
  flipBtn.addEventListener('click', () => { save({ flipStrings: !cfg.flipStrings }); lane.flip = cfg.flipStrings; paintSettings(); replayClass(flipBtn, 'is-press'); });
  qualBtns.forEach((b) => b.addEventListener('click', () => {
    save({ stageQuality: b.dataset.q as GameConfig['stageQuality'] });
    stage?.setQuality(cfg.stageQuality);
    paintSettings();
  }));
  calReset.addEventListener('click', () => { save({ inputOffsetMs: 0 }); paintCalib(); paintSettings(); });

  // калибровка прямо в настройках: 16 щелчков метронома, игрок дёргает открытую 5-ю струну
  const openCalibOverlay = () => {
    calBox.classList.remove('is-gone');
    settings.classList.add('is-calib');
    calBox.querySelector('button')!.textContent = 'Отмена';
  };
  const closeCalibOverlay = () => {
    for (const control of [calRun, micTest, devSel]) control.removeAttribute('disabled');
    calRun.textContent = 'Пройти калибровку';
    calBox.classList.add('is-gone');
    settings.classList.remove('is-calib');
  };
  const onCalibrated = (r: CalibResult) => {
    calBox.querySelector('button')!.textContent = 'К настройкам';
    if (r.ok) { save({ inputOffsetMs: Math.round(r.offsetMs * 10) / 10 }); paintCalib(); replayClass(calInfo, 'is-pop'); }
  };
  calRun.addEventListener('click', async () => {
    if (cv.isRunning || calRun.hasAttribute('disabled')) return;
    stopTest(); stopAttract(0.2);
    const id = ++micRequest;
    for (const control of [calRun, micTest, devSel]) control.setAttribute('disabled', '');
    calRun.textContent = 'Подключение…';
    try {
      await ac.resume();
      if (id !== micRequest || !settingsOpen) return;
      const source = await openMicSource(cfg.inputDeviceId || undefined);
      if (id !== micRequest || !settingsOpen) { source.stop(); return; }
      teardown();
      attach(source);
      await input?.ready;
      if (id !== micRequest || !settingsOpen) return;
      openCalibOverlay();
      metro ??= new Metronome(ac, 0.3);
      const q = 60 / 90, t0 = now() + 1.2;
      const count = [0, 1, 2, 3].map((k) => t0 + k * q);
      const beats = Array.from({ length: 16 }, (_, k) => t0 + (4 + k) * q);
      metro.schedule([...count, ...beats]);
      const res = await cv.start(beats, count);
      if (id !== micRequest || !settingsOpen) return;
      onCalibrated(res);
      input?.stop(); input = null; src?.stop(); src = null;
    } catch (e) {
      if (id !== micRequest || !settingsOpen) return;
      teardown(); closeCalibOverlay();
      calInfo.textContent = unavailableMicHint(e) ?? 'Нет доступа к микрофону. Разреши его в браузере.';
    }
  });
  calBox.querySelector('.fn-cal-cancel')!.addEventListener('click', () => {
    micRequest++; teardown(); closeCalibOverlay(); calRun.focus();
  });

  // ---------- клавиши ----------
  const onKey = (e: KeyboardEvent) => {
    if (root.querySelector('dialog[open]')) {
      if (pausePanel.open && e.code === 'Space') { e.preventDefault(); if (!e.repeat) resume(); }
      return;
    }
    if (e.key === 'Escape') {
      if (phase === 'play' || phase === 'done' || phase === 'loading') toMenu(true);
      else if (phase === 'menu') { stopAttract(); setPhase('title', true); }
      return;
    }
    if (phase === 'play' && e.code === 'Space') { e.preventDefault(); if (!e.repeat) pause(); return; }
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (phase === 'menu' && e.key === 'Enter' && e.target instanceof HTMLElement && e.target.closest('.fn-row, .fn-level, .fn-speed button')) {
      e.preventDefault(); begin('mic'); return;
    }
    if (e.target instanceof HTMLElement && e.target.closest('button, a') && e.target.matches(':focus-visible') && (e.key === 'Enter' || e.code === 'Space')) return;
    if (phase === 'title' && (e.key === 'Enter' || e.key === ' ')) { titlePlay.click(); e.preventDefault(); return; }
    if (phase !== 'menu') return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      select(sel + (e.key === 'ArrowDown' ? 1 : -1));
      listEl.querySelector<HTMLElement>('.is-sel')?.focus({ preventScroll: true });
    }
    if (e.key === 'Enter') { e.preventDefault(); begin('mic'); }
    if (e.key === '1' || e.key === '2' || e.key === '3') {
      const level = levelBtns[Number(e.key) - 1];
      level.click(); level.focus({ preventScroll: true });
    }
  };
  addEventListener('keydown', onKey);
  const resize = () => fit();
  addEventListener('resize', resize);

  // ---------- кадр ----------
  const stop = onFrame((dt) => {
    if ((phase === 'title' && !settingsOpen) || phase === 'done' || pausePanel.open) return;
    const t = now();
    // «что сейчас слышно» для картинки: часы звука минус задержка вывода, без ступенек
    const heard = view.at(t - outLat(), dt);
    // Звук может на несколько кадров отставать от картинки, пока браузер
    // передаёт блоки из AudioWorklet. Судим только обработанные блоки.
    const processed = Math.min(t, input?.processedUntil ?? t);
    for (const e of input?.drain() ?? []) {
      if ('midi' in e) tuner.set(e.name, e.cents);
      if (cv.isRunning) cv.onset(e.time);
      if (phase !== 'play' || !judge) continue;
      const time = songTimeOf(e.time);
      const j = 'midi' in e ? judge.onNote({ ...e, time }) : judge.onChord({ ...e, time });
      if (j) onJudgment(j);
    }
    if (cv.isRunning) cv.tick(t, outLat());

    const songT = t - songZero;
    if (phase === 'play' && !pausePanel.open) {
      if (judge) {
        for (const j of judge.tick(songTimeOf(processed))) onJudgment(j);
        while (nextCount < countIn.length && countIn[nextCount].t <= heard) {
          const c = countIn[nextCount++];
          countEl.textContent = c.text;
          countEl.className = `pl-count${c.text === 'GO!' ? ' is-go' : ''}`;
          replayClass(countEl, 'is-show');
        }
        // Если устройство отключилось и блоки перестали поступать, тоже завершаем песню.
        if (processed >= songZero + END || songT > END + 1) { finish(); return; }
      }
      progress.set(clamp(songT - playOffset, 0, END - playOffset), END - playOffset);
      const viewT = heard - songZero + cfg.videoOffsetMs / 1000;
      window.__ahLaneTime = viewT;
      lane.draw(viewT, performance.now() / 1000, dt);
      const cc = currentChord(viewT);
      card.set(cc.cur, cc.next);
      const line = viewT >= playOffset ? lyricAt(cur()!.lyrics, viewT / speedK()) : '';
      if (line !== lyric.textContent) lyric.textContent = line;
    } else if (phase === 'menu') {
      if (attract) {
        const pos = attract.offset + heard - attract.zero;
        const s = cur();
        if (s) {
          map.setHead(pos / s.duration);
          if (pos > Math.min(s.duration - 1, attract.offset + 26)) { stopAttract(.8); scheduleAttract(2500); }
        }
      }
      if (!document.hidden && !settingsOpen) map.draw(performance.now() / 1000, dt);
    }

    const lsrc = testSrc ?? src;
    if (lsrc) {
      const lv = lsrc.tap.read();
      const m = testSrc ? setMic : mic;
      m.set(dbToMeter(lv.db), lv.clipping);
      watch.push(t, lv.db, lv.peak, lv.clipping);
      const v = watch.verdict(t, testSrc ? true : phase === 'play' && lsrc.kind === 'mic');
      const hint = v === 'clip' ? HINT_CLIP : v === 'quiet' ? HINT_QUIET : null;
      if (testSrc) setMicHint.textContent = hint ?? (lv.db > -50 ? 'Слышу гитару — уровень хороший.' : 'Дёрни струну.');
      else mic.setHint(hint);
    } else mic.off();
  });

  // ---------- старт ----------
  setPhase(qs.has('song') || qs.get('screen') === 'menu' ? 'menu' : 'title');
  const sceneReady = mountStage();
  paintCalib();
  if (!menu.hidden) loadCatalog();
  document.fonts?.ready.then(() => fit());
  fit();

  return () => {
    disposed = true; root.classList.remove('has-scene');
    stop(); if (poll) clearInterval(poll); clearTimeout(errorTimer); clearTimeout(attractTimer); teardown(); stopTest(); audio.dispose();
    document.removeEventListener('visibilitychange', onVisibility);
    removeEventListener('resize', resize);
    removeEventListener('keydown', onKey);
    score.dispose(); mic.dispose(); setMic.dispose(); tuner.dispose(); stage?.dispose(); lane.dispose(); root.replaceChildren();
  };
}

const QUALITY_TEXT: Record<string, string> = { auto: 'Авто', high: 'Высокое', medium: 'Среднее', low: 'Низкое' };
const SPOT_ICON: Record<string, string> = { section: '⏱', string: '〰', chord: '▦', timing: '⇄', wrong: '✗' };
