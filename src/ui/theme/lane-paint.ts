// Геометрия табулатуры задана в CSS-пикселях и не зависит от разрешения Canvas.
import { STRING_LABELS } from '../../game/music';
import { clamp } from './anim';

type Ctx = CanvasRenderingContext2D;
export type PillKind = 'violet' | 'gold' | 'cyan' | 'miss';

interface Enamel { face: string; light: string; edge: string }

// Цвет принадлежит физической струне и остаётся на ней при перевороте грифа.
const STRINGS: Enamel[] = [
  { face: '#d2acff', light: '#f6daff', edge: '#8647cc' },
  { face: '#71d1ff', light: '#caecff', edge: '#246ccd' },
  { face: '#65edcc', light: '#cdfff2', edge: '#168e89' },
  { face: '#ffe980', light: '#ffffce', edge: '#c89424' },
  { face: '#ffa857', light: '#ffdfa6', edge: '#d6661f' },
  { face: '#ff7887', light: '#ffd8cc', edge: '#cf3555' },
];
const FINISH: Record<PillKind, Enamel> = {
  violet: STRINGS[0],
  cyan: STRINGS[1],
  gold: { face: '#ffdb58', light: '#fffde9', edge: '#e77000' },
  miss: { face: '#636785', light: '#b1b9d5', edge: '#303555' },
};
export const stringColor = (s: number) => STRINGS[s - 1].face;

export interface LaneLayout {
  x0: number; x1: number;
  hitX: number;
  top: number; gap: number;
  flip: boolean;
  pxPerSec: number;
  pill: number;
  low?: boolean;
  /** сколько пикселей холста в одном CSS-пикселе: нужно готовым картинкам плашек */
  density?: number;
}

export function laneLayout(w: number, h: number, flip = false, pxPerSec = 360): LaneLayout {
  const gap = clamp(Math.min(h * 0.052, w * 0.085), 19, 64);
  const top = h - gap * 6.9;
  return {
    x0: Math.round(gap * 1.62), x1: w, hitX: Math.round(Math.max(gap * 3.35, w * 0.135)),
    top, gap, flip, pxPerSec, pill: Math.round(gap * 0.72),
  };
}

export const stringY = (L: LaneLayout, s: number) => L.top + (L.flip ? 6 - s : s - 1) * L.gap;

// Тайлы текстур создаются один раз на весь сеанс.
let grain: HTMLCanvasElement | undefined;
let wire: HTMLCanvasElement | undefined;
function makeGrain() {
  const tile = document.createElement('canvas');
  tile.width = 768; tile.height = 384;
  const c = tile.getContext('2d')!;
  let seed = 42;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 3900; i++) {
    const x = rand() * tile.width, y = rand() * tile.height;
    const length = 6 + 260 * rand() ** 3;
    const drift = 0.6 * Math.sin(y * 0.23) + rand() - 0.5;
    c.strokeStyle = rand() < 0.6 ? '#010003' : '#e6bf9c';
    c.globalAlpha = rand() * 0.09;
    c.lineWidth = 0.3 + rand() * 1.2;
    c.beginPath();
    c.moveTo(x, y); c.quadraticCurveTo(x + length / 2, y + drift, x + length, y + drift * 0.6);
    if (x + length > tile.width) {
      c.moveTo(x - tile.width, y); c.lineTo(x + length - tile.width, y + drift * 0.6);
    }
    c.stroke();
  }
  return tile;
}

function makeWire() {
  const tile = document.createElement('canvas');
  tile.width = 4; tile.height = 12;
  const c = tile.getContext('2d')!;
  c.strokeStyle = '#16090080';
  c.beginPath(); c.moveTo(3.5, 0); c.lineTo(0.5, 12); c.stroke();
  return tile;
}

/** Лакированный гриф с тёмной окантовкой и отражениями прожекторов. */
export function drawLaneBacking(ctx: Ctx, L: LaneLayout, w: number, h: number, k = 1) {
  const g = L.gap, top = L.top - g * 0.55, bottom = L.top + 5.55 * g;
  const fade = ctx.createLinearGradient(0, top - g, 0, h);
  fade.addColorStop(0, '#090a1800'); fade.addColorStop(0.13, '#08091bb0'); fade.addColorStop(1, '#080820fa');
  ctx.fillStyle = fade;
  ctx.fillRect(0, top - g, w, h - top + g);
  const wood = ctx.createLinearGradient(0, top, 0, bottom);
  wood.addColorStop(0, '#101128'); wood.addColorStop(0.24, '#201c32');
  wood.addColorStop(0.55, '#121731'); wood.addColorStop(0.95, '#0f1026'); wood.addColorStop(1, '#06071c');
  ctx.globalAlpha = 0.82 + 0.18 * k;
  ctx.fillStyle = wood; ctx.fillRect(0, top, w, bottom - top);
  ctx.globalAlpha = 1;
  ctx.fillStyle = ctx.createPattern(grain ??= makeGrain(), 'repeat')!;
  ctx.fillRect(0, top, w, bottom - top);

  const sheen = ctx.createLinearGradient(0, 0, w, 0);
  sheen.addColorStop(0, '#04052b80'); sheen.addColorStop(0.21, '#ffa12d14');
  sheen.addColorStop(0.48, '#996aff09'); sheen.addColorStop(0.76, '#14c6f51a'); sheen.addColorStop(1, '#03132751');
  ctx.fillStyle = sheen; ctx.fillRect(0, top, w, bottom - top);
  const edge = ctx.createLinearGradient(0, 0, w, 0);
  edge.addColorStop(0, '#7c6177'); edge.addColorStop(0.14, '#ffc474'); edge.addColorStop(0.32, '#d27248');
  edge.addColorStop(0.55, '#545580'); edge.addColorStop(0.78, '#4eabbd'); edge.addColorStop(1, '#232340');
  // Под кромкой — тёплые и холодные отблески сцены.
  for (const y of [top, bottom]) {
    const rim = ctx.createLinearGradient(0, y - g * 0.14, 0, y + g * 0.14);
    rim.addColorStop(0, '#10162b00'); rim.addColorStop(0.44, '#accaff47');
    rim.addColorStop(0.72, '#0204158c'); rim.addColorStop(1, '#08091b00');
    ctx.fillStyle = rim; ctx.fillRect(0, y - g * 0.14, w, g * 0.28);
    ctx.fillStyle = '#03091c'; ctx.fillRect(0, y - 3, w, 7);
    ctx.fillStyle = edge; ctx.fillRect(0, y - 2, w, 1.8);
    ctx.globalAlpha = 0.42; ctx.fillRect(0, y + 1, w, 1); ctx.globalAlpha = 1;
  }
}

/** Лады прокручиваются вместе с событиями. На каждую четвёртую долю приходится двойная инкрустация. */
export function drawFrets(ctx: Ctx, L: LaneLayout, beat: number, interval: number) {
  if (!Number.isFinite(beat) || !Number.isFinite(interval) || interval <= 0) return;
  const g = L.gap, top = L.top - 0.55 * g, h = g * 6.1;
  const step = L.pxPerSec * interval;
  if (step < g * 0.7) return;
  const first = Math.floor(beat + (L.x0 - L.hitX) / step);
  const last = Math.ceil(beat + (L.x1 - L.hitX) / step);
  ctx.save();
  ctx.beginPath(); ctx.rect(L.x0, top + 2, L.x1 - L.x0, h - 4); ctx.clip();
  for (let i = first; i <= last; i++) {
    const x = L.hitX + (i - beat) * step;
    const down = i % 4 === 0;
    const thickness = (down ? 0.12 : 0.075) * g;
    ctx.fillStyle = '#0007'; ctx.fillRect(x - thickness, top, thickness * 2, h);
    const metal = ctx.createLinearGradient(0, top, 0, top + h);
    const highlight = 0.41 + 0.27 * Math.sin(x / L.x1 * Math.PI * 3);
    metal.addColorStop(0, '#4b5370'); metal.addColorStop(0.075, '#aab6d8');
    metal.addColorStop(highlight - 0.05, '#7f7686'); metal.addColorStop(highlight, '#ffecd6');
    metal.addColorStop(highlight + 0.14, '#464665'); metal.addColorStop(1, '#a3846c');
    ctx.globalAlpha = down ? 0.6 : 0.29;
    ctx.fillStyle = metal; ctx.fillRect(x - thickness / 2, top, thickness, h);
    ctx.fillStyle = '#f6f1eeac'; ctx.fillRect(x - thickness / 2, top, 1, h);
    ctx.globalAlpha = 1;
    if (i % 2 || step < g * 1.8) continue;
    const cx = x + step * 0.5, r = g * 0.18;
    for (let n = down ? -1 : 0; n <= (down ? 1 : 0); n += 2) {
      const y = L.top + (2.5 + n) * g;
      ctx.beginPath(); ctx.moveTo(cx, y - r); ctx.lineTo(cx + 1.6 * r, y);
      ctx.lineTo(cx, y + r); ctx.lineTo(cx - 1.6 * r, y); ctx.closePath();
      const pearl = ctx.createLinearGradient(cx - r, y - r, cx + r, y + r);
      pearl.addColorStop(0, '#c9aa7021'); pearl.addColorStop(0.5, '#f7edf26b'); pearl.addColorStop(1, '#b0fbff24');
      ctx.fillStyle = pearl; ctx.fill();
      ctx.strokeStyle = '#020512a6'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#fbedce1c';
      ctx.beginPath(); ctx.moveTo(cx, y - r); ctx.lineTo(cx + r * 1.6, y); ctx.lineTo(cx - r * 1.6, y); ctx.fill();
    }
  }
  ctx.restore();
}

/** Затухающая бегущая волна в момент щипка. */
function vibration(ctx: Ctx, L: LaneLayout, y: number, k: number) {
  const age = 1 - k;
  const len = L.gap * (5 + age * 18), x = L.hitX;
  const pulse = ctx.createLinearGradient(x, 0, x + len, 0);
  pulse.addColorStop(0, '#ffffed'); pulse.addColorStop(0.4, '#ffc153'); pulse.addColorStop(1, '#ff481500');
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const width = 1 + k * 1.5;
  const segments = L.low ? 28 : 60;
  // Ореол — та же линия, но шире и прозрачнее. Фильтр размытия на длинной линии каждый кадр
  // стоил дороже всей остальной ленты: в песнях с боем из-за него выпадали кадры.
  const halo = L.low ? 0 : 7 / (L.density ?? 1);
  for (let sign = -1; sign <= 1; sign += 2) {
    ctx.beginPath(); ctx.moveTo(x, y);
    for (let j = 1; j <= segments; j++) {
      const p = j / segments;
      const a = Math.sin(p * Math.PI) * Math.sin(18 * p - age * 22);
      ctx.lineTo(x + p * len, y + sign * a * L.gap * k * 0.22);
    }
    if (halo) {
      ctx.strokeStyle = '#ff8a19';
      ctx.globalAlpha = k * 0.2; ctx.lineWidth = width + halo * 1.5; ctx.stroke();
      ctx.globalAlpha = k * 0.3; ctx.lineWidth = width + halo * 0.6; ctx.stroke();
    }
    ctx.globalAlpha = k; ctx.strokeStyle = pulse; ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.restore();
}

/** Подсветка струн после удара поверх готового слоя струн: бегущая волна, яркая подпись и метка у порожка. */
export function drawStringGlow(ctx: Ctx, L: LaneLayout, glow: number[]) {
  const g = L.gap;
  ctx.save();
  ctx.font = '800 ' + Math.max(12, Math.round(g * 0.46)) + 'px Rubik, Inter, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let s = 1; s <= 6; s++) {
    const k = glow[s - 1] ?? 0;
    if (k <= 0) continue;
    const y = stringY(L, s);
    vibration(ctx, L, y, k);
    ctx.fillStyle = '#fff9d5';
    ctx.fillText(STRING_LABELS[s - 1], L.x0 / 2, y + 0.03 * g);
    ctx.fillStyle = '#ffd777';
    badge(ctx, L.x0 - g * 0.064, y - g * 0.19, g * 0.128, g * 0.38, g * 0.064); ctx.fill();
  }
  ctx.restore();
}

export function drawStrings(ctx: Ctx, L: LaneLayout, glow: number[] = []) {
  const g = L.gap, top = L.top - 0.55 * g;
  const winding = ctx.createPattern(wire ??= makeWire(), 'repeat')!;
  const glint = ctx.createLinearGradient(L.x0, 0, L.x1, 0);
  glint.addColorStop(0, '#ffb37524'); glint.addColorStop(0.16, '#ffedc89c');
  glint.addColorStop(0.32, '#efb59715'); glint.addColorStop(0.62, '#fff6d868');
  glint.addColorStop(0.78, '#90dcf77d'); glint.addColorStop(1, '#5a96a72b');
  ctx.save();
  ctx.fillStyle = '#06062573'; ctx.fillRect(0, top, L.hitX, g * 6.1);
  ctx.fillStyle = '#0e1029ed'; ctx.fillRect(0, top, L.x0, g * 6.1);
  ctx.fillStyle = '#c7f1ff3e'; ctx.fillRect(L.x0, top + 2, 1.5, 6.1 * g - 4);
  ctx.font = '800 ' + Math.max(12, Math.round(g * 0.46)) + 'px Rubik, Inter, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let s = 1; s <= 6; s++) {
    const y = stringY(L, s);
    const c = STRINGS[s - 1], k = glow[s - 1] ?? 0;
    const thickness = Math.max(1.2, g * (0.028 + s * 0.012));
    const y0 = y - thickness * 0.5;
    ctx.fillStyle = '#00010f99';
    ctx.fillRect(L.x0, y0 + 2, L.x1, thickness + 2);
    const steel = ctx.createLinearGradient(0, y0, 0, y0 + thickness);
    steel.addColorStop(0, '#564a55'); steel.addColorStop(0.23, s < 4 ? '#d5d8f5' : '#ddc2a6');
    steel.addColorStop(0.56, s < 4 ? '#8f98c8' : '#997861'); steel.addColorStop(1, '#362f41');
    ctx.fillStyle = steel; ctx.fillRect(L.x0, y0, L.x1, thickness);
    if (s >= 4) { ctx.fillStyle = winding; ctx.fillRect(L.x0, y0, L.x1, thickness); }
    ctx.fillStyle = glint; ctx.fillRect(L.x0, y0, L.x1, 1);
    if (k > 0) vibration(ctx, L, y, k);

    const plate = ctx.createLinearGradient(0, y - g * 0.36, 0, y + g * 0.36);
    plate.addColorStop(0, c.face + '30'); plate.addColorStop(1, c.edge + '0f');
    badge(ctx, L.x0 * 0.5 - g * 0.48, y - g * 0.36, g * 0.96, g * 0.72, g * 0.26);
    ctx.fillStyle = plate; ctx.fill();
    ctx.strokeStyle = c.face + '52'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = k ? '#fff9d5' : c.face;
    ctx.fillText(STRING_LABELS[s - 1], L.x0 / 2, y + 0.03 * g);
    ctx.fillStyle = k ? '#ffd777' : c.face;
    badge(ctx, L.x0 - g * 0.064, y - g * 0.19, g * 0.128, g * 0.38, g * 0.064); ctx.fill();
  }
  ctx.restore();
}

/** Светящийся порожек с парой стрелок и шестью посадочными местами для нот. */
export function drawHitLine(ctx: Ctx, L: LaneLayout, _h: number, intensity = 0, t = 0) {
  const x = L.hitX, g = L.gap;
  const top = L.top - g * 0.55, bottom = L.top + g * 5.55;
  ctx.save();
  const pulse = 0.8 + 0.12 * Math.sin(t * 6);
  const r = g * (0.53 + intensity * 0.66);
  const glow = ctx.createLinearGradient(x - r, 0, x + r, 0);
  glow.addColorStop(0, '#ff5f0000'); glow.addColorStop(0.5, '#ffaa11');
  glow.addColorStop(1, '#ff5f0000');
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = pulse * (0.62 + intensity * 0.42);
  ctx.fillStyle = glow; ctx.fillRect(x - r, top, 2 * r, bottom - top);
  ctx.globalAlpha = 1;
  const line = g * (0.067 + intensity * 0.035);
  ctx.fillStyle = '#fff9d9'; ctx.fillRect(x - line / 2, top, line, bottom - top);
  ctx.globalCompositeOperation = 'source-over';
  ctx.lineWidth = Math.max(1, 0.04 * g);
  for (let s = 1; s <= 6; s++) {
    const y = stringY(L, s), radius = g * 0.146;
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffbf4e'; ctx.stroke(); ctx.fillStyle = '#41230d'; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, radius * (0.5 + intensity * 0.4), 0, Math.PI * 2);
    ctx.fillStyle = '#ffefd0'; ctx.fill();
    ctx.globalCompositeOperation = 'lighter';
    const light = ctx.createRadialGradient(x, y, 0, x, y, radius * 3.3);
    light.addColorStop(0, '#fff9c661'); light.addColorStop(1, '#ff920000');
    ctx.fillStyle = light; ctx.fillRect(x - radius * 3.3, y - radius * 3.3, radius * 6.6, radius * 6.6);
    ctx.globalCompositeOperation = 'source-over';
  }
  const density = L.density;
  if (density) {
    // стрелки не меняются: рисуем их со свечением один раз, нижняя — зеркало верхней
    const look = `${g}|${density}`;
    if (!arrow || arrowLook !== look) {
      arrowLook = look;
      arrow = document.createElement('canvas');
      arrow.width = Math.ceil((g + 2 * ARROW_PAD) * density); arrow.height = Math.ceil((g + 2 * ARROW_PAD) * density);
      const c = arrow.getContext('2d')!;
      c.scale(density, density);
      hitArrow(c, g / 2 + ARROW_PAD, g / 2 + ARROW_PAD, g, -1);
    }
    const size = g + 2 * ARROW_PAD;
    ctx.drawImage(arrow, x - size / 2, top - size / 2, size, size);
    ctx.translate(x, bottom); ctx.scale(1, -1);
    ctx.drawImage(arrow, -size / 2, -size / 2, size, size);
  } else {
    hitArrow(ctx, x, top, g, -1);
    hitArrow(ctx, x, bottom, g, 1);
  }
  ctx.restore();
}

const ARROW_PAD = 12;
let arrow: HTMLCanvasElement | undefined;
let arrowLook = '';
function hitArrow(ctx: Ctx, x: number, y: number, g: number, sign: number) {
  ctx.shadowColor = '#ff7a00'; ctx.shadowBlur = 7;
  ctx.fillStyle = '#ffcc56';
  ctx.beginPath();
  ctx.moveTo(x - g * 0.38, y + sign * g * 0.25); ctx.lineTo(x + g * 0.38, y + sign * g * 0.25);
  ctx.quadraticCurveTo(x + g * 0.44, y + sign * g * 0.2, x + g * 0.32, y + sign * g * 0.1);
  ctx.lineTo(x + g * 0.1, y - sign * g * 0.12);
  ctx.quadraticCurveTo(x, y - sign * g * 0.21, x - g * 0.1, y - sign * g * 0.12);
  ctx.lineTo(x - g * 0.32, y + sign * g * 0.1);
  ctx.quadraticCurveTo(x - g * 0.44, y + sign * g * 0.2, x - g * 0.38, y + sign * g * 0.25);
  ctx.fill();
}

export interface PillOpts {
  string?: number;
  tailTo?: number;
  scale?: number;
  alpha?: number;
  flash?: number;
  trail?: number;
  /**
   * Брать плашку из готовой картинки. Свечение плашки — это размытие, самое дорогое в кадре ленты.
   * Рисуем плашку один раз и дальше только копируем: увеличение у линии удара — масштабом картинки,
   * вспышка после попадания — одной из нескольких картинок разной яркости. Длинные ноты рисуются как раньше.
   */
  sprite?: boolean;
}

interface PillSprite { image: HTMLCanvasElement; margin: number; width: number; height: number }
const sprites = new Map<string, PillSprite>();
let spriteLook = '';
/** Догрузился шрифт цифр — картинки плашек нужно нарисовать заново. */
export function forgetPillSprites() { sprites.clear(); }
/** Нарисовать картинку плашки заранее, пока песня ещё загружается. */
export function warmPillSprite(L: LaneLayout, label: string | number, string: number) {
  if (!L.density || L.pill <= 0) return;
  pillSprite(L, label, 'violet', string, L.density);
  pillSprite(L, label, 'miss', string, L.density);
  for (const flash of FLASH_STEPS) if (flash) pillSprite(L, label, 'gold', string, L.density, flash);
}

/** Яркость вспышки в картинках: ровно те значения, что бывают у ноты возле линии удара, и четыре ступени угасания. */
const FLASH_STEPS = [0, 0.35, 0.46, 0.7, 1.05, 1.4];
function flashStep(flash: number): number {
  if (flash < 0.04) return 0;
  for (const step of FLASH_STEPS) if (flash <= step + 0.005) return step;
  return FLASH_STEPS[FLASH_STEPS.length - 1];
}

function pillSprite(L: LaneLayout, label: string | number, kind: PillKind, string: number | undefined, density: number, flash = 0): PillSprite {
  // другой размер ленты или плотность пикселей — прежние картинки не подходят
  const look = `${L.pill}|${density}|${L.low ? 1 : 0}`;
  if (look !== spriteLook || sprites.size > 400) { sprites.clear(); spriteLook = look; }
  // у промаха и «золотой» плашки цвет от струны не зависит
  const key = `${kind}|${kind === 'miss' || kind === 'gold' ? 0 : string ?? 0}|${label}|${flash}`;
  let sprite = sprites.get(key);
  if (!sprite) {
    const h = L.pill, w = h * Math.max(1.6, 0.46 + String(label).length * 0.5);
    // запас под свечение (размытие задаётся в пикселях холста) и тень под плашкой
    const blur = L.low ? flash * 6 : h * (0.46 + flash * 0.48);
    const margin = Math.ceil(Math.max(h * 0.2, blur * 1.5 / density) + 3);
    const image = document.createElement('canvas');
    image.width = Math.ceil((w + 2 * margin) * density);
    image.height = Math.ceil((h + 2 * margin) * density);
    const c = image.getContext('2d')!;
    c.scale(density, density);
    paintPill(c, L, margin + w / 2, margin + h / 2, label, kind, { string, flash });
    sprite = { image, margin, width: image.width / density, height: image.height / density };
    sprites.set(key, sprite);
  }
  return sprite;
}

/** Скруглённая плашка с возможностью раздельно задать радиусы углов. */
export function badge(ctx: Ctx, x: number, y: number, w: number, h: number, radius: number | number[]) {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, radius);
}

export function drawNotePill(ctx: Ctx, L: LaneLayout, x: number, y: number, label: string | number, kind: PillKind = 'violet', o: PillOpts = {}) {
  const scale = o.scale ?? 1;
  const ready = o.sprite && L.density && !(o.tailTo && o.tailTo > x) && L.pill > 0 && scale > 0;
  if (!ready) { paintPill(ctx, L, x, y, label, kind, o); return; }
  if (o.alpha === 0) return;
  const c = o.string && kind !== 'miss' && kind !== 'gold' ? STRINGS[o.string - 1] : FINISH[kind];
  // плашка рисуется от своей высоты: увеличенная — это та же картинка в другом масштабе
  const h = L.pill * scale, w = h * Math.max(1.6, 0.46 + String(label).length * 0.5);
  const sprite = pillSprite(L, label, kind, o.string, L.density!, flashStep(o.flash ?? 0));
  const before = ctx.globalAlpha;
  ctx.globalAlpha = before * (o.alpha ?? 1);
  if (o.trail) {
    // шлейф — простой треугольник с градиентом, он дешёвый и остаётся под плашкой
    const end = x + w * o.trail;
    const fade = ctx.createLinearGradient(x, 0, end, 0);
    fade.addColorStop(0, c.face + 'eb'); fade.addColorStop(1, c.face + '00');
    ctx.fillStyle = fade; ctx.beginPath();
    ctx.moveTo(x, y - h * 0.29); ctx.lineTo(end, y);
    ctx.lineTo(x, y + h * 0.29); ctx.fill();
  }
  ctx.drawImage(sprite.image, x - w / 2 - sprite.margin * scale, y - h / 2 - sprite.margin * scale, sprite.width * scale, sprite.height * scale);
  ctx.globalAlpha = before;
}

/** Плашка, нарисованная целиком: градиенты, свечение, блик, цифра. */
function paintPill(ctx: Ctx, L: LaneLayout, x: number, y: number, label: string | number, kind: PillKind = 'violet', o: PillOpts = {}) {
  const c = o.string && kind !== 'miss' && kind !== 'gold' ? STRINGS[o.string - 1] : FINISH[kind];
  const h = L.pill * (o.scale ?? 1);
  const w = h * Math.max(1.6, 0.46 + String(label).length * 0.5);
  const flash = o.flash ?? 0;
  if (h <= 0 || o.alpha === 0) return;
  ctx.save(); ctx.globalAlpha *= o.alpha ?? 1;
  if (o.tailTo && o.tailTo > x) {
    const length = o.tailTo - x;
    const tail = ctx.createLinearGradient(0, y - h * 0.21, 0, y + h * 0.21);
    tail.addColorStop(0, c.light); tail.addColorStop(0.26, c.face); tail.addColorStop(1, c.edge);
    ctx.fillStyle = tail;
    badge(ctx, x, y - h * 0.21, length, h * 0.42, Math.min(length, h * 0.2)); ctx.fill();
    ctx.fillStyle = '#0b0e2570';
    ctx.fillRect(o.tailTo - h * 0.26, y - h * 0.21, h * 0.06, h * 0.42);
  } else if (o.trail) {
    const end = x + w * o.trail;
    const fade = ctx.createLinearGradient(x, 0, end, 0);
    fade.addColorStop(0, c.face + 'eb'); fade.addColorStop(1, c.face + '00');
    ctx.fillStyle = fade; ctx.beginPath();
    ctx.moveTo(x, y - h * 0.29); ctx.lineTo(end, y);
    ctx.lineTo(x, y + h * 0.29); ctx.fill();
  }

  const left = x - w / 2, top = y - h / 2;
  badge(ctx, left - h * 0.04, top + h * 0.08, w + h * 0.08, h + h * 0.085, h * 0.42);
  ctx.fillStyle = '#02021496'; ctx.fill();
  const face = ctx.createLinearGradient(0, top, 0, top + h);
  face.addColorStop(0, c.light); face.addColorStop(0.29, c.face); face.addColorStop(0.66, c.face); face.addColorStop(1, c.edge);
  ctx.lineJoin = 'round';
  ctx.shadowBlur = L.low ? flash * 6 : h * (0.46 + flash * 0.48); ctx.shadowColor = c.face + (flash ? 'f3' : 'ad');
  badge(ctx, left, top, w, h, h * 0.37);
  ctx.lineWidth = Math.max(2, h * 0.10);
  ctx.strokeStyle = '#0a0820'; ctx.stroke(); ctx.shadowBlur = 0;
  ctx.fillStyle = face; ctx.fill();
  ctx.strokeStyle = flash ? '#ffffe3' : c.light;
  ctx.lineWidth = Math.max(1, h * 0.033) * (1 + flash); ctx.stroke();
  badge(ctx, left + h * 0.09, top + h * 0.058, w - h * 0.18, h * 0.32, [h * 0.25, h * 0.25, h * 0.09, h * 0.09]);
  const gleam = ctx.createLinearGradient(0, top, 0, top + h * 0.37);
  gleam.addColorStop(0, '#ffffff76'); gleam.addColorStop(1, '#ffffff00');
  ctx.fillStyle = gleam; ctx.fill();
  ctx.fillStyle = kind === 'miss' ? '#fffced' : '#0d0b21';
  ctx.font = '800 ' + Math.max(8, Math.round(h * 0.81)) + 'px Rubik, Inter, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(label), x, y + h * 0.028, w * 0.78);
  ctx.restore();
}

interface Spark { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; hue: number }

export class Sparks {
  private list: Spark[] = [];
  emit(x: number, y: number, n = 24, hue = 38, power = 1) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (80 + Math.random() * 380) * power;
      const max = 0.25 + Math.random() * 0.45;
      this.list.push({ x, y, vx: Math.cos(a) * sp * 0.7 - 40, vy: Math.sin(a) * sp, life: max, max, size: 1 + Math.random() * 2.4, hue: hue + (Math.random() * 16 - 8) });
    }
    if (this.list.length > 1500) this.list.splice(0, this.list.length - 1500);
  }
  update(dt: number) {
    for (const p of this.list) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 420 * dt; p.vx *= 1 - dt * 2; }
    this.list = this.list.filter((p) => p.life > 0);
  }
  draw(ctx: CanvasRenderingContext2D) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const p of this.list) {
      const k = p.life / p.max;
      ctx.strokeStyle = `hsla(${p.hue}, 100%, ${60 + k * 30}%, ${k})`;
      ctx.lineWidth = p.size * (0.35 + k * 0.65);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.037, p.y - p.vy * 0.037);
      ctx.stroke();
    }
    ctx.restore();
  }
  clear() { this.list.length = 0; }
  get count() { return this.list.length; }
}
