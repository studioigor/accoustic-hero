import { h } from '../theme/dom';
import { action, icon } from '../theme/icons';
import { LEVELS, type LevelName } from '../../game/chart';
import { SPEEDS, type Song } from '../songs/song-data';
import { SongMap } from '../songs/song-map';

export const LEVEL_TEXT: Record<LevelName, string> = { easy: 'Лёгкий', medium: 'Средний', hard: 'Сложный' };

const art = (id: string) => import.meta.env.BASE_URL + 'art/' + id + '.webp';
export function artwork(song: Song) {
  if (song.files?.includes('cover.jpg')) return import.meta.env.BASE_URL + 'songs/' + encodeURIComponent(song.slug) + '/cover.jpg';
  return art('acoustic-stage');
}

export function createLobby(root: HTMLElement) {
  const help = action('utility.help', 'help', 'Как играть');
  const settings = action('utility.settings', 'settings', 'Настройки');
  const full = action('utility.full', 'expand', 'Во весь экран', true);
  const titlePlay = action('primary.fn-cta', 'play', 'Играть');
  const titleTune = action('secondary.fn-tune', 'tuner', 'Тюнер');
  const menuBack = action('utility.fn-back', 'back', 'Назад', true);
  const menuTune = action('utility.menu-tune', 'tuner', 'Тюнер');
  const menuSound = action('utility.menu-sound', 'sound', 'Музыка в меню', true);
  const bar = h('header.topbar', null,
    h('div.topbar__left', null, menuBack, h('span.brand', null, 'Acoustic ', h('b', null, 'Hero'))),
    h('nav.tools', null, menuTune, help, settings, menuSound, full));
  if (!document.fullscreenEnabled) full.hidden = true;
  full.onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { /* Системная кнопка полноэкранного режима остаётся доступна. */ }
  };
  const title = h('div.fn-title', null,
    h('div.fn-title__inner', null,
      h('h1', null, h('img.fn-logo', { src: art('marquee'), alt: 'Acoustic Hero' })),
      h('div.fn-tagline', null, 'Ритм-игра на настоящей гитаре'),
      h('div.fn-actions', null, titlePlay, titleTune)),
    h('div.fn-tip', null, icon('headphones'), 'Для игры понадобятся микрофон и наушники'));
  const listEl = h('div.fn-list', { 'aria-label': 'Песни' });
  const songTitle = h('h2.fn-song__title');
  const songSub = h('div.fn-song__sub');
  const songBest = h('div.fn-song__best');
  const sleeve = h('img.sleeve', { alt: '' }) as HTMLImageElement;
  const map = new SongMap();
  const levelBtns = LEVELS.map((l, i) => h('button.fn-level', { 'data-l': l },
    h('span.fn-level__dots', null, ...[0, 1, 2].map((k) => h(`i${k <= i ? '.is-on' : ''}`))),
    h('b', null, LEVEL_TEXT[l]), h('span.fn-level__n')));
  const speedBtns = SPEEDS.map((s) => h('button', { 'data-s': String(s) }, `${s}%`));
  const speedInfo = h('span.fn-speedinfo');
  const startBtn = action('primary.fn-go', 'mic', 'Играть с микрофоном');
  const selfBtn = action('secondary.fn-demo', 'play', 'Без гитары');
  const calibChip = h('button.fn-calchip');
  const cancelLoad = action('secondary.cancel-load', 'back', 'Отмена');
  const loading = h('div.fn-loading', null, h('span', { role: 'status' }, 'Подготовка звука…'), cancelLoad);
  const songPanel = h('section.fn-song', null,
    h('div.fn-song__head', null,
      h('div.album', null, h('div.vinyl'), sleeve),
      h('div.fn-song__meta', null, songSub, songTitle, songBest)),
    h('div.fn-map', null, map.canvas, map.marker),
    h('div.fn-options', null,
      h('div.fn-lbl', null, 'Сложность'),
      h('div.fn-levels', null, ...levelBtns)),
    h('div.fn-speed', null, h('span.fn-lbl', null, 'Скорость'), h('div.fn-speeds', null, ...speedBtns), speedInfo),
    h('div.fn-actions', null, startBtn, selfBtn));
  const rawPanel = h('section.fn-raw.is-gone');
  const count = h('span.count');
  const menu = h('div.fn-menu', null,
    h('div.fn-menu__inner', null,
      h('section.fn-menu__left', null,
        h('h2.setlist', null, icon('record'), 'Выбор песни', count),
        listEl),
      songPanel, rawPanel),
    h('footer.menu-foot', null,
      h('div.keys', null, h('kbd', null, '↑'), h('kbd', null, '↓'), ' Песня', h('kbd', null, '1–3'), ' Уровень', h('kbd', null, 'Enter'), ' Играть'),
      calibChip));
  const backdrop = h('div.poster');
  root.append(backdrop, title, menu, bar, loading);
  return { bar, help, cancelLoad, settings, titlePlay, titleTune, menuTune, menuSound, title, menu, menuBack,
    listEl, songTitle, songSub, songBest, sleeve, map, levelBtns, speedBtns, speedInfo, startBtn, selfBtn,
    calibChip, songPanel, rawPanel, count };
}

export function openHelp(root: HTMLElement) {
  const close = action('utility.close', 'close', 'Закрыть', true);
  const dialog = h('dialog.ah-panel.help-dialog', { 'aria-label': 'Как играть' },
    h('div.fn-set__head', null, h('h2', null, 'Как играть'), close),
    ...[
      ['Подключи микрофон', 'Надень наушники. Направь микрофон на 12-й лад с расстояния 20–30 см. Проверь строй в тюнере и пройди калибровку в настройках.'],
      ['Выбери партию', 'В сет-листе выбери песню, сложность и скорость. Для знакомства с партией нажми «Без гитары». В этом режиме игра сама сыграет пример.'],
      ['Следи за струнами', 'Сверху — самая тонкая струна e. Цифра показывает лад, 0 — открытая струна. Сыграй ноту в момент пересечения золотой линии. Длинный след показывает, сколько держать звук.'],
      ['Собери комбо', 'Цифры друг над другом играй вместе. Стрелка подскажет направление удара. Попадания подряд увеличивают множитель очков. В конце можно выбрать фрагмент для тренировки.'],
    ].map(([title, body], i) => h('section.how', null, h('b', null, '0' + (i + 1)), h('div', null, h('h3', null, title), h('p', null, body)))),
    h('div.keys', null, h('kbd', null, 'Пробел'), ' Пауза ', h('kbd', null, 'Esc'), ' Назад')) as HTMLDialogElement;
  root.append(dialog);
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
  dialog.showModal();
}
