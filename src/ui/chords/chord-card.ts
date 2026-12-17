// Диаграммы текущего и следующего аккорда с подсветкой найденных струн.
import { h } from '../theme/dom';
import { replayClass } from '../theme/anim';
import { CHORD_FINGERS, CHORD_SHAPES, isPowerChord } from '../../game/chord-shapes';
import { stringColor } from '../theme/lane-paint';

const SVGNS = 'http://www.w3.org/2000/svg';

/** SVG-диаграмма аккорда: 6 вертикальных струн (6-я слева), от 4 ладов. */
export function chordSvg(name: string, big = true, custom?: (number | null)[]): SVGSVGElement {
  const shape = custom ?? CHORD_SHAPES[name] ?? [null, null, null, null, null, null];
  // пальцы знаем только у своих аппликатур; у аккорда из импортированной песни точки без цифр
  const fingers = (!custom || custom.join() === (CHORD_SHAPES[name] ?? []).join() ? CHORD_FINGERS[name] : null) ?? [];
  const frets = shape.filter((f): f is number => f != null && f > 0);
  const maxF = frets.length ? Math.max(...frets) : 0;
  const base = maxF > 4 ? Math.min(...frets) : 1;
  const rows = Math.max(4, maxF - base + 1);
  const W = 120, H = 140, x0 = 18, x1 = 102, y0 = 30, y1 = 128, dx = (x1 - x0) / 5, dy = (y1 - y0) / rows;
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.classList.add('cd-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', name + ', от шестой струны к первой: ' + shape.map(f => f == null ? 'заглушить' : f).join(', '));
  if (!big) svg.classList.add('is-small');
  let s = '';
  // порожек или номер лада
  s += base === 1 ? `<rect x="${x0 - 1}" y="${y0 - 5}" width="${x1 - x0 + 2}" height="5" rx="2" class="cd-nut"/>` : `<text x="${x0 - 9}" y="${y0 + dy * 0.62}" class="cd-base">${base}</text>`;
  for (let k = 0; k <= rows; k++) s += `<line x1="${x0}" x2="${x1}" y1="${y0 + k * dy}" y2="${y0 + k * dy}" class="cd-fret"/>`;
  for (let i = 0; i < 6; i++) s += `<line x1="${x0 + i * dx}" x2="${x0 + i * dx}" y1="${y0}" y2="${y1}" class="cd-str" data-s="${6 - i}" style="--string-color:${stringColor(6 - i)};stroke-width:${1.1 + (5 - i) * 0.25}"/>`;
  shape.forEach((f, i) => {
    const x = x0 + i * dx, str = 6 - i;
    if (f == null) s += `<text x="${x}" y="${y0 - 10}" class="cd-mute">×</text>`;
    else if (f === 0) s += `<circle cx="${x}" cy="${y0 - 14}" r="4.6" class="cd-open" data-s="${str}" style="--string-color:${stringColor(str)}"/>`;
    else {
      const y = y0 + (f - base + 0.5) * dy;
      s += `<g class="cd-dot" data-s="${str}" style="--string-color:${stringColor(str)}"><circle cx="${x}" cy="${y}" r="8.2"/><text x="${x}" y="${y + 4}">${fingers[i] || ''}</text></g>`;
    }
  });
  svg.innerHTML = s;
  return svg;
}

export class ChordCard {
  readonly el: HTMLElement;
  private nameEl = h('div.cd-name');
  private kindEl = h('div.cd-kind');
  private box = h('div.cd-box');
  private nextBox = h('div.cd-next__box');
  private nextName = h('div.cd-next__name');
  private cur = '';
  private nxt = '';
  /** Аппликатура по имени из самой песни (лады от 6-й струны к 1-й); нет — берём из своих CHORD_SHAPES. */
  shapeOf: ((name: string) => (number | null)[] | undefined) | null = null;
  constructor() {
    this.el = h('div.cd.ah-panel.is-empty', { 'aria-hidden': 'true' },
      h('div.cd-head', null, h('div.cd-lbl', null, 'АККОРД'), this.kindEl),
      h('div.cd-main', null, this.nameEl, this.box),
      h('div.cd-next', null, h('div.cd-lbl', null, 'ДАЛЬШЕ'), this.nextName, this.nextBox));
  }
  /** Текущий и следующий аккорд (пусто — одиночные ноты или конец). */
  set(cur: string | null, next: string | null) {
    cur ??= ''; next ??= '';
    if (cur !== this.cur) {
      this.cur = cur;
      this.el.classList.toggle('is-empty', !cur);
      this.el.setAttribute('aria-hidden', String(!cur));
      if (cur) {
        this.nameEl.textContent = cur;
        this.nameEl.dataset.length = String(cur.length);
        this.kindEl.textContent = chordKind(cur);
        this.box.replaceChildren(chordSvg(cur, true, this.shapeOf?.(cur)));
        replayClass(this.el, 'is-flip');
      }
    }
    if (next !== this.nxt) {
      this.nxt = next;
      this.nextName.textContent = next || '—';
      this.nextName.dataset.length = String(next.length);
      this.nextBox.replaceChildren(...(next ? [chordSvg(next, false, this.shapeOf?.(next))] : []));
      replayClass(this.nextBox, 'is-in');
    }
  }
  /** Удар засчитан или нет: найденные струны загораются, ненайденные краснеют. */
  flash(hit: boolean, foundStrings: number[], allStrings: number[]) {
    const svg = this.box.querySelector('svg');
    if (!svg) return;
    svg.querySelectorAll('[data-s]').forEach((n) => {
      const s = Number(n.getAttribute('data-s'));
      const expected = allStrings.includes(s);
      const found = foundStrings.includes(s);
      n.classList.toggle('is-on', expected && found);
      n.classList.toggle('is-off', expected && !found);
    });
    this.el.classList.remove(hit ? 'is-bad' : 'is-hit');
    replayClass(this.el, hit ? 'is-hit' : 'is-bad');
  }
}

/** «минор», «мажор», «пауэр-корд» — подпись под именем аккорда (у песен бывают Bm7, Fmaj7, Cadd9…). */
export function chordKind(name: string): string {
  if (isPowerChord(name)) return 'пауэр-корд · без терции';
  if (/maj7$/.test(name)) return 'мажор с большой септимой';
  if (/m7$/.test(name)) return 'минорный септаккорд';
  if (/7$/.test(name)) return 'септаккорд';
  if (/add9$/.test(name)) return 'мажор с ноной';
  if (/sus[24]$/.test(name)) return 'без терции · sus';
  if (/dim$/.test(name)) return 'уменьшённый';
  return /m$/.test(name) ? 'минор' : 'мажор';
}
