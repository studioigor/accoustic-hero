// Световая программа: что делают головы и лампы в каждый момент. Считает долю такта по часам песни,
// выбирает рисунок движения (заливка, веер, крест, волна, столбы), а поверх — события игры:
// попадание, промах, рубеж комбо, финал.
import * as THREE from 'three';
import type { Head, Rig } from './rig';
import type { StageMode } from './stage3d';

type Pattern = 'wash' | 'fan' | 'cross' | 'chase' | 'pillar';

const hex = (h: string) => new THREE.Color(h);
/** Палитры: [боковая левая, боковая правая, верх у центра, верх посередине, верх с краю, пол у центра, пол с краю]. */
const PALETTES: THREE.Color[][] = [
  ['#738fff', '#49d2ed', '#ffcb88', '#ffac52', '#98dfff', '#ffc06e', '#5c89ff'].map(hex),
  ['#5db7f9', '#a18aff', '#ffe2af', '#609fff', '#ffd48d', '#69f1ff', '#ffbc66'].map(hex),
  ['#ffac50', '#53ceec', '#ffe1a4', '#f9ae49', '#73a5ff', '#ffc060', '#78d8ff'].map(hex),
];
const WHITE = new THREE.Color(1, 0.94, 0.84);

function role(h: Head): number {
  if (h.kind === 'side') return h.u < 0 ? 0 : 1;
  if (h.kind === 'top') return Math.abs(h.pos.x) < 1.8 ? 2 : Math.abs(h.pos.x) < 3.2 ? 3 : 4;
  return Math.abs(h.pos.x) < 2 ? 5 : 6;
}

export class LightShow {
  mode: StageMode = 'title';
  energyTarget = 0;
  energy = 0;
  bpm: number | null = null;
  beatZero = 0;
  /** общая вспышка (попадание, комбо) и её цвет */
  flash = 0;
  flashColor = new THREE.Color(1, 0.8, 0.5);
  /** провал света на промахе: 0…1 */
  dip = 0;
  dipWrong = false;
  /** насколько лучи сведены к центру (дёргаются на попадании) */
  twitch = 0;
  /** удар «бочки»: пластик барабана и тёплое зарево вздрагивают */
  thump = 0;
  /** огибающая доли: 1 на ударе, спадает к следующему */
  env = 0;
  beat = 0;
  /** добавка плотности дыма (взрыв комбо «поддаёт дыма») */
  smokeBurst = 0;
  /** тёплое зарево за барабанами */
  warm = 0.6;
  /** 0 — нет финала, 1 — спокойный, 2 — средний, 3 — салют */
  finaleLevel = 0;
  private fanUpUntil = -1;
  private toCameraUntil = -1;
  private strobes: number[] = [];
  private blinderEnv = 0;
  private rampEnv = 0;
  private time = 0;
  private lastBeatIndex = -1e9;
  private tmp = new THREE.Color();
  /** события для сцены: новая доля (номер), чтобы качнуть тарелку */
  onBeat?: (index: number, downbeat: boolean) => void;

  setTempo(bpm: number | null, beatZero: number) { this.bpm = bpm && bpm > 20 && bpm < 400 ? bpm : null; this.beatZero = beatZero; this.lastBeatIndex = -1e9; }

  hit(perfect: boolean, chord: boolean, power: number) {
    // попадания идут подряд по 4–6 в секунду: добавки маленькие и с потолком, иначе кадр выгорает в белое
    this.flash = Math.min(0.5, this.flash + (chord ? 0.26 : 0.13) * power);
    if (perfect) this.flashColor.setRGB(1, 0.78, 0.36); else this.flashColor.setRGB(0.62, 0.66, 1);
    this.twitch = Math.min(0.36, this.twitch + (chord ? 0.24 : 0.09));
    this.rampEnv = Math.min(1.2, this.rampEnv + (chord ? 0.9 : 0.5));
    this.thump = Math.min(1, this.thump + (chord ? 0.9 : 0.45));
    if (chord) this.blinderEnv = Math.max(this.blinderEnv, 0.16 + 0.12 * this.energy);
  }

  miss(wrong: boolean) {
    this.dip = 1;
    this.dipWrong = wrong;
    this.flash *= 0.3;
    this.twitch = 0;
  }

  /** Взрыв на рубеже комбо: level 1…4. */
  comboBurst(level: number) {
    const t = this.time;
    this.fanUpUntil = t + 1.5 + level * 0.25;
    this.strobes = [t + 0.02, t + 0.13, ...(level >= 2 ? [t + 0.24] : [])];
    this.flash = 1.0;
    this.flashColor.setRGB(1, 0.9, 0.7);
    this.smokeBurst = Math.min(1, 0.5 + level * 0.15);
    this.rampEnv = 1.4;
    this.thump = 1.2;
  }

  startFinale(level: number) {
    this.finaleLevel = level;
    const t = this.time;
    if (level >= 3) {
      this.toCameraUntil = t + 4.2;
      this.strobes = [t + 0.02, t + 0.13, t + 0.24];
      this.flash = 1.0; this.flashColor.setRGB(1, 0.9, 0.7);
      this.smokeBurst = 1;
    } else if (level === 2) {
      this.fanUpUntil = t + 2.2;
      this.flash = 0.7; this.flashColor.setRGB(1, 0.8, 0.5);
    }
  }

  resetFinale() { this.finaleLevel = 0; this.toCameraUntil = -1; this.fanUpUntil = -1; this.strobes = []; }

  private pattern(): Pattern {
    if (this.mode === 'title') return (['fan', 'wash', 'cross', 'fan'] as Pattern[])[Math.floor(this.beat / 16) & 3];
    if (this.mode === 'menu') return 'wash';
    if (this.mode === 'result') return this.finaleLevel >= 2 ? 'fan' : 'wash';
    const phrase = Math.floor(this.beat / 16);
    const e = this.energy;
    if (!this.bpm || e < 0.22) return 'wash';
    // последняя доля фразы на высокой энергии — все лучи встают столбами перед «раскрытием»
    if (e > 0.6 && ((Math.floor(this.beat) % 16) + 16) % 16 === 15) return 'pillar';
    if (e < 0.55) return (['wash', 'fan', 'cross', 'fan'] as Pattern[])[phrase & 3];
    return (['fan', 'cross', 'chase', 'cross'] as Pattern[])[phrase & 3];
  }

  private aim(rig: Rig, h: Head, p: Pattern, b: number) {
    const i = h.index, sx = h.u < 0 ? -1 : 1, PI = Math.PI, x = h.pos.x;
    if (h.kind === 'top') {
      const inner = Math.abs(x) < 1.8;
      switch (p) {
        case 'wash':
          //  тёплые у центра светят на барабаны, остальные расходятся к усилителям и краям
          if (inner) rig.aimAt(h, sx * 0.45 + Math.sin(b * 0.25 + i) * 0.25, 1.1, -2.2 + Math.cos(b * 0.2 + i) * 0.3);
          else rig.aimAt(h, x * 1.12 + Math.sin(b * 0.25 + i) * 0.35, 0, 0.5 + Math.abs(x) * 0.22 + Math.cos(b * 0.2 + i * 1.7) * 0.5);
          break;
        case 'fan': rig.aimDir(h, Math.sin(b * PI / 4 + h.u * 1.4) * 0.7 + h.u * 0.3, -1, 0.62 + 0.38 * Math.sin(b * PI / 8 + i)); break;
        // Главное правило игры: между зрителем и барабанами лучи не скрещиваются — иначе янтарный, синий и бирюзовый
        // складываются в белое пятно поверх установки. Крест рисуется ЗА барабанами, в плоскости задней фермы:
        // установка остаётся чётким силуэтом перед ним. Точки скрещения у трёх пар голов разнесены по высоте и ходят вразнобой.
        case 'cross': {
          const rank = Math.abs(x) < 1.8 ? 0 : Math.abs(x) < 3.2 ? 1 : 2;
          rig.aimAt(h, -x * [2.3, 1.15, 0.55][rank] + Math.sin(b * PI / 4 + rank * 2.1) * 0.9, 0.45, -3.8 + rank * 0.2);
          break;
        }
        // волна наклона к залу; лучи не уходят в объектив — иначе они закрывают собой всю сцену
        case 'chase': { const k = 0.5 + 0.5 * Math.sin(b * PI / 2 - i * 0.9); rig.aimDir(h, h.u * 0.5, -1, 0.2 + 1.0 * k); break; }
        // столбы: все верхние головы смотрят отвесно вниз — узкая «клетка» света за барабанами
        case 'pillar': rig.aimDir(h, h.u * 0.05, -1, 0.08); break;
      }
    } else if (h.kind === 'side') {
      switch (p) {
        case 'wash': rig.aimAt(h, sx * 1.9 + Math.sin(b * 0.2 + i) * 0.45, 0, 1.1 + Math.cos(b * 0.17) * 0.35); break;
        case 'fan': rig.aimAt(h, Math.sin(b * PI / 8 + (sx > 0 ? PI : 0)) * 3.0, 0.3, 0.6 + Math.cos(b * PI / 8) * 1.0); break;
        case 'cross': rig.aimAt(h, sx * (1.3 + Math.sin(b * PI / 8) * 0.5), 0, 1.5); break;
        case 'chase': rig.aimAt(h, sx * (-0.6 + 2.2 * Math.sin(b * PI / 4)), 0.2, 1.5); break;
        case 'pillar': rig.aimAt(h, sx * 3.0, 0, 1.5); break;
      }
    } else {
      switch (p) {
        case 'wash': rig.aimDir(h, h.u * 0.5 + Math.sin(b * 0.3 + i) * 0.1, 1, 0.24); break;
        case 'fan': rig.aimDir(h, Math.sin(b * PI / 4 + i * 0.9) * 0.62 + h.u * 0.15, 1, 0.3); break;
        case 'cross': rig.aimDir(h, -sx * 0.72 + Math.sin(b * PI / 8) * 0.18, 1, 0.2); break;
        case 'chase': rig.aimDir(h, ((Math.floor(b) + i) & 1 ? 0.55 : -0.55) + h.u * 0.1, 1, 0.3); break;
        case 'pillar': rig.aimDir(h, h.u * 0.04, 1, 0.06); break;
      }
    }
  }

  /** dt — время кадра, now — часы песни (в них считается доля), time — время картинки. */
  update(dt: number, now: number, time: number, rig: Rig, camera: THREE.Vector3) {
    this.time = time;
    this.energy += (this.energyTarget - this.energy) * (1 - Math.exp(-dt * (this.energyTarget > this.energy ? 2.2 : 1.3)));
    const k = (rate: number) => Math.exp(-dt * rate);
    this.flash *= k(5.5); this.dip *= k(3.4); this.twitch *= k(7); this.thump *= k(9); this.smokeBurst *= k(0.55);
    this.blinderEnv *= k(6); this.rampEnv *= k(5);

    // доля
    let b: number, accent = 0.75;
    if (this.bpm) {
      this.beat = b = (now - this.beatZero) * this.bpm / 60;
      const idx = Math.floor(b);
      const down = ((idx % 4) + 4) % 4 === 0;
      this.env = Math.exp(-3.6 * (b - idx));
      accent = down ? 1 : 0.62;
      if (idx !== this.lastBeatIndex) {
        if (Math.abs(idx - this.lastBeatIndex) < 4) this.onBeat?.(idx, down);
        this.lastBeatIndex = idx;
      }
    } else {
      this.beat = b = time * 0.9;
      this.env = 0.5 + 0.5 * Math.sin(time * 1.1);
      accent = 0.35;
    }

    const e = this.mode === 'play' ? this.energy : this.mode === 'title' ? 0.7 : this.mode === 'result' ? (this.finaleLevel >= 3 ? 1 : 0.4) : 0.3;
    const fanUp = time < this.fanUpUntil, toCam = time < this.toCameraUntil;
    // стробоскоп: короткие вспышки и темнота между ними
    let strobe = 0;      // 1 — вспышка, −1 — пауза между вспышками
    this.strobes = this.strobes.filter((t) => time < t + 0.11);
    for (const t of this.strobes) { if (time >= t && time < t + 0.055) strobe = 1; else if (strobe === 0 && time >= t + 0.055 && time < t + 0.11) strobe = -1; }

    const pat = this.pattern();
    const active = this.mode === 'title' ? 12 : this.mode === 'menu' ? 8 : this.mode === 'result' ? (this.finaleLevel >= 2 ? 12 : 8) : 6 + Math.round(6 * this.energy);
    const phraseIdx = Math.floor(b / 32);
    const palette = PALETTES[this.mode === 'play' && this.bpm && this.energy > 0.35 ? (this.energy > 0.75 ? [2, 0, 1, 2][phraseIdx & 3] : [0, 1][phraseIdx & 1]) : this.mode === 'result' && this.finaleLevel >= 3 ? 2 : 0];
    const sat = this.mode === 'play' ? 0.95 + 0.05 * this.energy : 1;
    const calm = this.mode === 'result' && this.finaleLevel === 1;
    // бюджет света: чем больше лучей горит, тем тусклее каждый. На высокой энергии сцена цветнее и живее, но не белее
    const norm = Math.sqrt(6 / Math.max(6, active));

    for (const h of rig.heads) {
      const i = h.index, sx = h.u < 0 ? -1 : 1;
      // куда светить
      const flasher = toCam && Math.floor(time / 0.32) % 12 === i;
      if (flasher) {
        // финал: головы по очереди «стреляют» в объектив — короткий блик; остальные в это время держат веер
        rig.aimAt(h, camera.x, camera.y + 0.1, camera.z);
      } else if (fanUp || toCam) {
        // веер: верхние расходятся «хвостом павлина» вниз и в стороны, напольные — вверх, боковые скрещиваются над сценой.
        // В объектив никто не светит: сцена остаётся видна
        const sway = Math.sin(time * 2.2 + i) * (toCam ? 0.25 : 0.08);
        if (h.kind === 'top') rig.aimDir(h, h.u * 1.45 + sway, -1, 0.45);
        else if (h.kind === 'side') rig.aimAt(h, -sx * 1.2 + sway * 2, 3.3, -2.6);
        else rig.aimDir(h, h.u * 0.95 + sway, 1, 0.2);
      } else this.aim(rig, h, pat, b);
      if (this.twitch > 0.01 && !toCam && !fanUp) {
        const p0 = h.tPan, t0 = h.tTilt;
        // рывок на попадании: головы вздрагивают к центру задника (за барабаны), а не к самим барабанам
        if (h.kind === 'floor') rig.aimDir(h, -h.u * 0.3, 1, 0.3); else rig.aimAt(h, h.u * 0.8, 2.8, -4.0);
        h.tPan = p0 + (h.tPan - p0) * this.twitch * 0.4;
        h.tTilt = t0 + (h.tTilt - t0) * this.twitch * 0.4;
      }
      // раскрытие луча
      h.tZoom = pat === 'pillar' ? 0.06 : h.kind === 'side' ? 0.123 : pat === 'wash' ? 0.11 : 0.1 - 0.02 * e;
      if (fanUp || toCam) h.tZoom = flasher ? 0.05 : 0.085;

      // цвет
      const c = this.tmp.copy(palette[role(h)]);
      if (sat < 1) { const l = c.r * 0.3 + c.g * 0.5 + c.b * 0.2; c.lerp(new THREE.Color(l + 0.25, l + 0.22, l + 0.3), 1 - sat); }
      if (calm) c.lerp(WHITE, 0.45).lerp(PALETTES[0][2], 0.35);
      if (strobe > 0 || flasher) c.lerp(WHITE, strobe > 0 ? 0.7 : 0.5);
      h.tColor.copy(c);

      // яркость
      let I = (h.kind === 'side' ? 1.0 : h.kind === 'top' ? 0.86 : 0.56) * norm;
      if (i >= active) I = 0;
      if (this.bpm) {
        I *= 0.64 + 0.36 * this.env * accent * (0.35 + 0.65 * e);
        if (pat === 'chase' && h.kind !== 'side') I *= ((Math.floor(b * 2) + i) % 3 === 0) ? 1.2 : 0.3;
      } else I *= 0.82 + 0.18 * Math.sin(time * 0.8 + i * 1.3);
      if (this.mode === 'menu') I *= h.u > 0 ? 1.05 : 0.5;
      if (calm) I *= 0.75;
      if (pat === 'cross') I *= 0.85;
      I *= 1 - this.dip * 0.6;
      if (i < active) I += this.flash * 0.1;
      if (fanUp || toCam) I = Math.max(I, flasher ? 1.0 : 0.6);
      if (strobe > 0) I = 1.15; else if (strobe < 0) I *= 0.12;
      h.kickGain = norm;
      h.tInt = I;
    }

    // блайндеры, рампа, зарево
    const downbeatBlind = this.bpm && this.mode === 'play' && this.energy > 0.7 && accent === 1 ? this.env * 0.22 * this.energy : 0;
    let bl = Math.max(this.blinderEnv, downbeatBlind, toCam ? 0.35 + 0.2 * Math.sin(time * 9) : 0);
    if (strobe > 0) bl = 0.8; else if (strobe < 0) bl *= 0.2;
    if (this.mode === 'title') bl = Math.max(bl, 0.2 + 0.08 * Math.sin(time * 0.7));
    if (this.mode === 'menu' || calm) bl = Math.max(bl, 0.1);
    if (this.mode === 'play') bl = Math.max(bl, 0.07 + 0.1 * this.energy);
    rig.blinder = bl * (1 - this.dip * 0.6);
    rig.ramp = (0.3 + 0.3 * e + this.rampEnv * 0.75 + (this.bpm ? this.env * accent * 0.22 : 0)) * (1 - this.dip * 0.5);
    this.warm = Math.min(0.9, 0.56 + 0.12 * e + this.thump * 0.1 + (this.bpm ? this.env * accent * 0.1 : this.env * 0.06) + bl * 0.18) * (1 - this.dip * 0.55);
  }

  /** насколько быстро головы догоняют цель (0…1) */
  get agility() {
    if (this.time < this.fanUpUntil || this.time < this.toCameraUntil) return 1;
    if (this.mode === 'play') return 0.15 + 0.7 * this.energy;
    return this.mode === 'title' ? 0.25 : 0.12;
  }
}
