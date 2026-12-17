// 3D-сцена Acoustic Hero: концертная сцена целиком из кода — фермы, движущиеся головы
// с объёмными лучами, дым, барабаны, усилители, глянцевый пол с отражением, свечение, искры и конфетти.
// Сцена — декорация под лентой нот: всё яркое живёт в верхних 55–60 % кадра.
//
//   const stage = new Stage3D(root, { quality: 'auto', clock: () => audioContext.currentTime });
//   stage.setMode('play'); stage.setTempo(96, beatZero); stage.hit({ … }); stage.combo(30); stage.finale(0.95);
//
// Файлы: set.ts — декорация, rig.ts — головы и лучи, show.ts — световая программа, smoke.ts — дым,
// particles.ts — пыль, искры, конфетти, floor.ts — пол и отражение, post.ts — свечение и финальный проход,
// camera.ts — камера, quality.ts — автоупрощение.
import * as THREE from 'three';
import './stage3d.css';
import { CameraRig } from './camera';
import { Floor } from './floor';
import { Headliner } from './headliner';
import { Instrument } from './instrument';
import { simplifyLighting } from './software';
import { MAX_BEAMS, createBeamShared, createMaterials, createSceneDepth, type BeamShared, type SceneDepth, type StageMaterials } from './materials';
import { Confetti, Dust, Sparks } from './particles';
import { Post } from './post';
import { QualityGovernor } from './quality';
import { Rig } from './rig';
import { LAYOUT, bakeContactShadows, buildSet, type StageSet } from './set';
import { LightShow } from './show';
import { Smoke, type SmokeLight } from './smoke';
import { makeEnvTexture, makeFloorDetailTexture, makeNoiseTexture } from './textures';

export type StageMode = 'title' | 'menu' | 'play' | 'result';
export type StageQuality = 'high' | 'medium' | 'low';
export interface StageHit { grade: 'perfect' | 'good'; strings: number[]; chord: boolean; combo: number; multiplier: number }
export interface StageOptions { quality?: StageQuality | 'auto'; clock?: () => number }
export interface StageProbe { quality: StageQuality; fps: number; mode: StageMode; energy: number; draws: number; frameMs: number; auto: boolean; triangles: number; renderer: string;
  /** 1 — холст в полный размер; 0.5 — «запасной парашют»: низкое качество не тянет, рисуем вдвое меньше */
  scale: number;
  /** только с ?st3sync: сколько миллисекунд занял сам кадр вместе с видеокартой (без ожидания экрана) */
  renderMs?: number }

declare global { interface Window { __ahStage?: StageProbe } }

/** Рубежи комбо, на которых сцена «взрывается»: 10, 20, 30, 50, 100 и дальше каждые 50. */
function comboLevel(n: number): number {
  if (n >= 100 && n % 50 === 0) return 4;
  if (n === 50) return 3;
  if (n === 30) return 2;
  if (n === 20) return 1.5;
  if (n === 10) return 1;
  return 0;
}

const isQuality = (v: unknown): v is StageQuality => v === 'high' || v === 'medium' || v === 'low';
const OCC_SIDE = 20;
const FX_LAYER = 1;
/** сила настоящих источников света (кандела): ключевой, контровой, боковые */
const KEY_I = 132, BACK_I = 56, SIDE_I = 110, HEMI_I = .68;
const BACKDROP_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform float uTime;
uniform vec3 uLow;
uniform vec3 uMid;
uniform vec3 uTop;
varying vec3 vWorld;
void main() {
  float h = clamp(vWorld.y / 24.0, 0.0, 1.0);
  vec3 c = mix(uLow, uMid, smoothstep(0.0, 0.22, h));
  c = mix(c, uTop, smoothstep(0.2, 0.85, h));
  float n = texture2D(uNoise, vWorld.xy * 0.011 + vec2(uTime * 0.004, 0.0)).r;
  c *= 0.7 + 0.7 * n;
  gl_FragColor = vec4(c, 1.0);
}`;
const BACKDROP_VERT = /* glsl */ `
varying vec3 vWorld;
void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vWorld = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`;

/** У игры остаются звук и табулатура даже на устройствах без WebGL 2. */
export class Stage3D {
  readonly canvas = document.createElement('canvas');
  onQuality?: (q: StageQuality, fps: number) => void;
  private scene?: Concert;
  private mode: StageMode = 'title';
  private bpm: number | null = null;
  private zero = 0;
  private energy = 0;
  private opts: StageOptions;

  constructor(private parent: HTMLElement, opts: StageOptions = {}) {
    this.opts = { ...opts };
    this.canvas.className = 'st3-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    parent.prepend(this.canvas);
    this.canvas.addEventListener('webglcontextlost', this.onLost);
    this.canvas.addEventListener('webglcontextrestored', this.mount);
    this.mount();
  }

  private onLost = (event: Event) => {
    event.preventDefault();
    // Старые текстуры, буферы и отражения относятся к утраченному контексту.
    this.canvas.classList.add('st3-fallback');
    this.scene?.dispose();
    this.scene = undefined;
  };

  private mount = () => {
    const gl = this.canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance',
    });
    if (gl && (gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) {
      this.scene = new Concert(this.parent, gl, this.opts);
      this.scene.onQuality = (q, fps) => this.onQuality?.(q, fps);
      this.scene.setTempo(this.bpm, this.zero);
      this.scene.setMode(this.mode);
      this.scene.setEnergy(this.energy);
      this.canvas.classList.remove('st3-fallback');
    } else {
      this.canvas.classList.add('st3-fallback');
    }
  };

  get quality(): StageQuality { return this.scene?.quality ?? 'low'; }
  set quality(q: StageQuality) { this.setQuality(q); }
  setQuality(q: StageQuality | 'auto') { this.opts.quality = q; this.scene?.setQuality(q); }
  setVisible(visible: boolean) {
    if (this.canvas.hidden === !visible) return;
    this.canvas.hidden = !visible;
    this.scene?.resumeIfVisible();
  }
  setMode(mode: StageMode) { this.mode = mode; this.scene?.setMode(mode); }
  setTempo(bpm: number | null, beatZero?: number) {
    this.bpm = bpm;
    this.zero = beatZero ?? this.opts.clock?.() ?? performance.now() / 1000;
    this.scene?.setTempo(bpm, this.zero);
  }
  hit(h: StageHit) { this.scene?.hit(h); }
  miss(wrong: boolean) { this.scene?.miss(wrong); }
  combo(n: number) { this.scene?.combo(n); }
  setEnergy(e: number) { this.energy = e; this.scene?.setEnergy(e); }
  finale(accuracy: number) { this.scene?.finale(accuracy); }
  dispose() {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.mount);
    this.scene?.dispose();
    this.scene = undefined;
    this.canvas.remove();
  }
}

class Concert {
  readonly canvas: HTMLCanvasElement;
  /** Качество сменилось (само или вручную). */
  onQuality?: (q: StageQuality, fps: number) => void;

  private parent: HTMLElement;
  private clock: () => number;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private cam = new CameraRig();
  private post: Post;
  private shared: BeamShared;
  private depth: SceneDepth = createSceneDepth();
  private mats: StageMaterials;
  private set: StageSet;
  private rig: Rig;
  private floor: Floor;
  private headliner: Headliner;
  private instrument?: Instrument;
  private portrait = 1;
  private smoke: Smoke;
  private smokeLight: SmokeLight;
  private dust: Dust;
  private sparks: Sparks;
  private confetti: Confetti;
  private show = new LightShow();
  private governor: QualityGovernor;
  private lights: { hemi: THREE.HemisphereLight; key: THREE.SpotLight; back: THREE.PointLight; indigo: THREE.SpotLight; blue: THREE.SpotLight; ramps: THREE.PointLight[] };
  private backdrop: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private textures: THREE.Texture[] = [];
  private envRT: THREE.WebGLRenderTarget | null = null;
  private timeU = { value: 0 };
  private time = 0;
  private lastFrame = 0;
  private raf = 0;
  /** Шаг экрана, мс: по нему сцена выбирает свою частоту. До первых замеров считаем экран 60-герцовым. */
  private refresh = 1000 / 60;
  private rafPrev = 0;
  private rafSteps = new Float32Array(120).fill(1000 / 60);
  private rafSorted = new Float32Array(120);
  private rafAt = 0;
  /** Разгрузка посреди песни: во сколько раз реже рисовать сцену (см. quality.ts). */
  private relief = 1;
  private disposed = false;
  private mode: StageMode = 'title';
  private width = 2; private height = 2;
  private statAt = 0;
  private avgFrame = 1/30;
  /** «Запасной парашют»: если и низкое качество не тянет (нет видеокарты), холст рисуется в половину размера. */
  private rescueScale = 1;
  private software = false;
  private fence: WebGLSync | null = null;
  private slowLowFor = 0;
  private draws = 0; private tris = 0;
  private gpuName = '';
  private fireworksUntil = -1;
  private nextFirework = 0;
  private resizeObs: ResizeObserver | null = null;
  private onResize = () => this.resize();
  private tmpV = new THREE.Vector3();
  private tmpC = new THREE.Color();
  /** ?st3sync — после каждого кадра ждать видеокарту (gl.finish): только для честного замера цены кадра */
  private syncGpu = false;
  private renderMs = 0;

  constructor(parent: HTMLElement, private gl: WebGL2RenderingContext, opts: StageOptions) {
    this.parent = parent;
    this.clock = opts.clock ?? (() => performance.now() / 1000);
    // ?quality= в адресе важнее настроек игры: удобно для замера производительности
    const fromUrl = new URLSearchParams(location.search).get('quality');
    const want: StageQuality | 'auto' = isQuality(fromUrl) || fromUrl === 'auto' ? fromUrl : opts.quality ?? 'auto';
    this.syncGpu = new URLSearchParams(location.search).has('st3sync');
    const renderer = new THREE.WebGLRenderer({ context: gl, canvas: gl.canvas as HTMLCanvasElement });
    this.renderer = renderer;
    renderer.setClearColor('#0a1022', 1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.info.autoReset = false;
    this.canvas = renderer.domElement;
    try {
      const gl = renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      this.gpuName = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    } catch { this.gpuName = '?'; }

    const keep = <T extends THREE.Texture>(t: T) => { this.textures.push(t); return t; };
    const noise = keep(makeNoiseTexture());
    this.scene.fog = new THREE.FogExp2('#0a1022', 0.026);
    this.software = /swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render/i.test(this.gpuName);
    if (!this.software) {
      const env = keep(makeEnvTexture());
      const pmrem = new THREE.PMREMGenerator(renderer);
      this.envRT = pmrem.fromEquirectangular(env);
      pmrem.dispose();
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = .54;
    }

    this.shared = createBeamShared();
    this.mats = createMaterials(this.shared);
    this.set = buildSet(this.mats);
    this.headliner = new Headliner(this.mats, noise);
    this.scene.add(this.set.group, this.headliner.group);

    this.rig = new Rig(this.shared, this.mats, noise, 6, this.depth);
    this.scene.add(this.rig.group);

    const occ = keep(bakeContactShadows(this.set.footprints, OCC_SIDE));
    this.floor = new Floor(this.shared, keep(makeFloorDetailTexture()), occ, noise, OCC_SIDE);
    this.scene.add(this.floor.mesh);

    this.backdrop = new THREE.Mesh(new THREE.PlaneGeometry(170, 44), new THREE.ShaderMaterial({
      vertexShader: BACKDROP_VERT, fragmentShader: BACKDROP_FRAG,
      uniforms: { uNoise: { value: noise }, uTime: this.timeU, uLow: { value: new THREE.Color('#0a1022') }, uMid: { value: new THREE.Color('#141e3b') }, uTop: { value: new THREE.Color('#0b0e1a') } },
    }));
    this.backdrop.position.set(0, 20, -22);
    this.backdrop.frustumCulled = false;
    this.scene.add(this.backdrop);

    this.smokeLight = {
      uAmbient: { value: new THREE.Color() }, uWarm: { value: new THREE.Color() }, uIndigo: { value: new THREE.Color() }, uBlue: { value: new THREE.Color() },
      uFlash: { value: new THREE.Color() }, uTime: this.timeU, uNoise: { value: noise }, uWarmPos: { value: new THREE.Vector3(0, 1.9, -4) },
    };
    this.smoke = new Smoke(this.smokeLight, this.depth);
    this.scene.add(this.smoke.group);

    this.dust = new Dust(this.shared, this.timeU, 1600);
    this.sparks = new Sparks(3600, this.timeU);
    this.confetti = new Confetti(900, this.timeU);
    this.scene.add(this.dust.points, this.sparks.mesh, this.confetti.mesh);
    // всё прозрачное и светящееся — на втором слое: оно рисуется вторым проходом, когда глубина сцены уже известна
    for (const o of [this.dust.points, this.sparks.mesh, this.rig.glows.mesh, ...this.rig.heads.map((h) => h.beam)]) o.layers.set(FX_LAYER);
    this.smoke.group.traverse((o) => o.layers.set(FX_LAYER));

    // настоящих источников немного: общий, тёплый ключевой (он один даёт тени), контровой за барабанами,
    // индиго слева и синий справа, две лампы рампы. Остальной свет — от лучей (см. materials.ts).
    const hemi = new THREE.HemisphereLight('#93b9da', '#211c28', HEMI_I);
    const key = new THREE.SpotLight('#ffd5ae', KEY_I, 26, 0.74, 0.85, 2);
    key.position.set(0, 6.4, 3.2); key.target.position.set(0, 0.9, -2.2);
    key.shadow.mapSize.set(1024, 1024); key.shadow.camera.near = 2; key.shadow.camera.far = 18; key.shadow.bias = -0.0006; key.shadow.normalBias = 0.02;
    const back = new THREE.PointLight('#ffa64c', BACK_I, 12, 2);
    back.position.set(0, 2.2, -4.7);
    const indigo = new THREE.SpotLight('#6389ff', SIDE_I, 30, 0.5, 1, 2);
    indigo.position.set(-7.2, 5.6, 2.4); indigo.target.position.set(-2.2, 0.9, -1.0);
    const blue = new THREE.SpotLight('#48ccff', SIDE_I, 30, 0.5, 1, 2);
    blue.position.set(7.2, 5.6, 2.4); blue.target.position.set(2.2, 0.9, -1.0);
    const R = LAYOUT.riser;
    const ramps = [-1, 1].map((s) => { const p = new THREE.PointLight('#ffb060', 4, 5, 2); p.position.set(s * (R.w / 2 - 0.44), R.h + 0.3, R.z + R.d / 2 + 0.1); return p; });
    this.lights = { hemi, key, back, indigo, blue, ramps };
    this.scene.add(hemi, key, key.target, back, indigo, indigo.target, blue, blue.target, ...ramps);

    this.post = new Post(renderer);
    this.show.onBeat = (idx, down) => this.onBeat(idx, down);
    this.cam.setMode('title', true);

    // Программный WebGL компилирует сложные шейдеры на процессоре. Сразу
    // берём облегчённый набор, чтобы не тратить первые такты на замеры.
    if (this.software) simplifyLighting(this.scene);
    if (this.software && want === 'auto') this.rescueScale = .68;
    this.governor = new QualityGovernor(isQuality(want) ? want : this.software ? 'low' : 'high', (q, fps) => { this.applyQuality(q); this.onQuality?.(q, fps); });
    this.governor.auto = want === 'auto';
    this.governor.onStride = (stride) => { this.relief = stride; };
    this.applyQuality(this.governor.quality);

    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
    if (typeof ResizeObserver !== 'undefined') { this.resizeObs = new ResizeObserver(this.onResize); this.resizeObs.observe(parent); }
    this.publish();
    this.raf = requestAnimationFrame(this.frame);
  }

  private onVisibility = () => this.resumeIfVisible();

  /** Время скрытой вкладки не попадает в расчёт FPS. */
  resumeIfVisible() {
    cancelAnimationFrame(this.raf);
    if (this.disposed || document.hidden || this.canvas.hidden || this.renderer.getContext().isContextLost()) return;
    this.lastFrame = 0;
    this.rafPrev = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  /**
   * Шаг экрана — медиана интервалов между кадрами за последние 120 кадров: метки времени у браузера гуляют
   * на пару миллисекунд, а отдельные кадры выпадают. Экран медленнее 60 Гц не предполагаем: иначе слабая
   * машина, которая не успевает и половины кадров, сошла бы за медленный экран.
   */
  private trackRefresh(step: number) {
    if (step < 2 || step > 100) return;
    this.rafSteps[this.rafAt] = step;
    this.rafAt = (this.rafAt + 1) % this.rafSteps.length;
    if (this.rafAt % 20) return;
    this.rafSorted.set(this.rafSteps);
    this.rafSorted.sort();
    this.refresh = Math.min(1000 / 59, this.rafSorted[this.rafSorted.length >> 1]);
  }

  /**
   * Через сколько кадров экрана рисовать сцену. В меню хватает 30 кадров в секунду. В игре сцена — декорация
   * под лентой нот: на экранах 120 Гц и быстрее она идёт через кадр, а лента нот — на каждом.
   * Иначе видеокарта не успевает за экраном, и кадры выходят то через 8, то через 16 мс.
   */
  private stride(lobby: boolean): number {
    const hz = 1000 / this.refresh;
    return lobby ? Math.max(1, Math.round(hz / 30)) : Math.max(1, Math.floor(hz / 60 + .25)) * this.relief;
  }

  // ───────────────────────── интерфейс ─────────────────────────

  /** Текущее качество с учётом автоматической подстройки. */
  get quality(): StageQuality { return this.governor.quality; }

  /** Качество из настроек игры: 'auto' — снова автоупрощение, иначе зафиксировать. */
  setQuality(q: StageQuality | 'auto'): void {
    const scale = this.software && q === 'auto' ? .68 : 1;
    if (this.rescueScale !== scale) { this.rescueScale = scale; this.slowLowFor = 0; this.resize(true); }
    if (this.software && q === 'auto') this.governor.force('low');
    this.governor.force(q);
    this.publish();
  }

  /** Плавный перелёт камеры и смена света. */
  setMode(mode: StageMode): void {
    if (mode === this.mode) return;
    if (this.mode === 'result') { this.show.resetFinale(); this.sparks.clear(); this.confetti.clear(); this.fireworksUntil = -1; }
    this.mode = mode;
    this.show.mode = mode;
    // обратно вверх по качеству — только между песнями: во время игры лишний рывок никому не нужен
    this.governor.holdUp = mode === 'play';
    // и вниз тоже: посреди песни сцена только рисуется реже, отложенный шаг делаем, когда песня закончилась
    this.governor.deferDown = mode === 'play';
    if (mode !== 'play') this.governor.settle();
    if (this.canvas.hidden || !this.lastFrame) this.portrait = mode==='title' ? 1 : 0;
    this.cam.setMode(mode, this.canvas.hidden || !this.lastFrame);
    this.publish();
  }

  /** Темп песни: лучи и огни идут в такт. beatZero — время первой доли по clock(). null — без темпа. */
  setTempo(bpm: number | null, beatZero?: number): void { this.show.setTempo(bpm, beatZero ?? this.clock()); }

  /** Попадание: вспышка, лучи дёргаются к центру, рампа, искры с края подиума; на аккорде — сильнее. */
  hit(h: StageHit): void {
    const perfect = h.grade === 'perfect';
    const power = (perfect ? 1 : 0.7) * (1 + Math.min(0.5, (h.multiplier - 1) * 0.12));
    this.show.hit(perfect, h.chord, power);
    const R = LAYOUT.riser;
    const strings = h.strings.length ? h.strings : [3];
    for (const head of this.rig.heads) {
      const mine = strings.includes(head.string);
      if (mine || h.chord) {
        head.kick = Math.min(0.75, head.kick + (mine ? 0.6 : 0.22) * power);
        this.rig.jolt(head, (Math.random() - 0.5) * (h.chord ? 5 : 2.4), (Math.random() - 0.5) * (h.chord ? 3 : 1.4));
      }
    }
    const warm = perfect ? this.tmpC.setRGB(1, 0.74, 0.3) : this.tmpC.setRGB(0.5, 0.75, 1);
    const cool = perfect ? new THREE.Color(1, 0.95, 0.8) : new THREE.Color(0.8, 0.6, 1);
    for (const s of strings) {
      const x = (3.5 - Math.min(6, Math.max(1, s))) * 0.72;
      this.sparks.burst(this.tmpV.set(x, R.h + 0.03, R.z + R.d / 2 + 0.06), h.chord ? 9 : 12, {
        dir: new THREE.Vector3(0, 1, 0.3), spread: 0.4, speed: [1.6, 4.2 * power], life: [0.3, 0.75], color: warm, color2: cool, bright: 5, size: 2, gravity: 7.5, drag: 1.4, jitter: 0.12,
      });
    }
    // тарелки качаются на ударе
    const cy = this.set.cymbals;
    const kickCymbal = (i: number, v: number) => { const c = cy[((i % cy.length) + cy.length) % cy.length]; c.vx += (Math.random() - 0.3) * v; c.vz += (Math.random() - 0.5) * v; };
    kickCymbal(strings[0] - 1, perfect ? 2.6 : 1.8);
    if (h.chord) { kickCymbal(0, 4.2); kickCymbal(1, 3.6); this.cam.kick(1.2); }
  }

  /** Промах: короткий провал света — холодный, на неверной ноте красноватый. Без вспышек. */
  miss(wrong: boolean): void { this.show.miss(wrong); }

  /** Комбо. На рубежах 10/20/30/50/100 (и дальше каждые 50) — взрыв: холодные фонтаны искр, лучи веером, стробоскоп. */
  combo(n: number): void {
    const level = comboLevel(n);
    if (!level) return;
    this.show.comboBurst(level);
    this.cam.kick(level >= 2 ? 2 : 1.4);
    const R = LAYOUT.riser, z = R.z + R.d / 2 + 0.35;
    const xs = level >= 3 ? [-R.w / 2 - 0.4, -1.4, 1.4, R.w / 2 + 0.4, -4.75, 4.75] : level >= 2 ? [-R.w / 2 - 0.4, -1.4, 1.4, R.w / 2 + 0.4] : [-R.w / 2 - 0.4, R.w / 2 + 0.4];
    xs.forEach((x, i) => this.fountain(x, Math.abs(x) > 4 ? 0.9 : z, 1.2 + level * 0.3, i * 0.03));
    this.set.cymbals.forEach((c) => { c.vx += (Math.random() - 0.3) * 5; c.vz += (Math.random() - 0.5) * 5; });
  }

  /** 0…1: больше лучей, быстрее движение, насыщеннее цвет. */
  setEnergy(e: number): void { this.show.energyTarget = Math.min(1, Math.max(0, Number.isFinite(e) ? e : 0)); }

  /** Финал (экран результата): от 0,9 — салют, конфетти и все лучи на камеру; ниже — спокойнее. */
  finale(accuracy: number): void {
    const level = accuracy >= 0.9 ? 3 : accuracy >= 0.7 ? 2 : 1;
    this.show.resetFinale();
    this.show.startFinale(level);
    const R = LAYOUT.riser, z = R.z + R.d / 2 + 0.35;
    if (level === 3) {
      this.cam.kick(2);
      [-R.w / 2 - 0.4, -1.4, 1.4, R.w / 2 + 0.4].forEach((x, i) => this.fountain(x, z, 2.6, i * 0.05));
      this.fireworksUntil = this.time + 6.5; this.nextFirework = this.time + 0.15;
      const now = this.time;
      this.confetti.shoot(now, this.tmpV.set(-4.3, 0.6, 0.8), new THREE.Vector3(0.45, 1, -0.2), 260, 9);
      this.confetti.shoot(now, this.tmpV.set(4.3, 0.6, 0.8), new THREE.Vector3(-0.45, 1, -0.2), 260, 9);
      this.sparks.later(0.9, () => this.confettiRain(220));
      this.sparks.later(2.6, () => this.confettiRain(160));
    } else if (level === 2) {
      [-R.w / 2 - 0.4, R.w / 2 + 0.4].forEach((x, i) => this.fountain(x, z, 1.5, i * 0.05));
      this.confettiRain(150);
    }
  }

  /** Убрать всё: кадры, слушатели, геометрию, текстуры, контекст WebGL. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.instrument?.dispose();
    this.resizeObs?.disconnect();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
    });
    this.rig.dispose(); this.floor.dispose(); this.smoke.dispose(); this.dust.dispose(); this.sparks.dispose(); this.confetti.dispose(); this.post.dispose();
    this.mats.all.forEach((m) => m.dispose());
    this.mats.textures.forEach((t) => t.dispose());
    this.textures.forEach((t) => t.dispose());
    this.lights.key.shadow.map?.dispose();
    this.envRT?.dispose();
    this.renderer.renderLists.dispose();
    if (this.fence) this.gl.deleteSync(this.fence);
    this.renderer.dispose();
    if (!this.renderer.getContext().isContextLost()) this.renderer.forceContextLoss();
    if (window.__ahStage === this.probe) delete window.__ahStage;
  }

  // ───────────────────────── внутреннее ─────────────────────────

  private probe: StageProbe = { quality: 'high', fps: 60, mode: 'title', energy: 0, draws: 0, frameMs: 16.7, auto: true, triangles: 0, renderer: '', scale: 1 };

  private publish() {
    const p = this.probe;
    p.quality = this.governor.quality; p.fps = Math.round(10 / this.avgFrame) / 10; p.frameMs = Math.round(this.avgFrame * 100000) / 100;
    p.mode = this.mode; p.energy = Math.round(this.show.energy * 1000) / 1000; p.draws = this.draws; p.triangles = this.tris; p.auto = this.governor.auto; p.renderer = this.gpuName; p.scale = this.rescueScale;
    window.__ahStage = p;
  }

  private fountain(x: number, z: number, duration: number, delay: number) {
    const pos = new THREE.Vector3(x, 0.08, z);
    const go = () => this.sparks.fountain(pos, duration, 520, {
      dir: new THREE.Vector3((Math.random() - 0.5) * 0.04, 1, 0.02), spread: 0.075, speed: [6.2, 10.5], life: [0.55, 1.25],
      color: new THREE.Color(1, 0.93, 0.78), color2: new THREE.Color(0.72, 0.86, 1), bright: 7, size: 2.3, gravity: 7.5, drag: 0.9, jitter: 0.06,
    });
    if (delay > 0) this.sparks.later(delay, go); else go();
  }

  private confettiRain(count: number) {
    const A = LAYOUT.arch;
    for (let i = 0; i < 6; i++) {
      this.confetti.shoot(this.time, this.tmpV.set(-A.x + 0.6 + (i / 5) * (A.x * 2 - 1.2), A.h + 0.5, A.z + 1.2 + Math.random() * 2), new THREE.Vector3((Math.random() - 0.5) * 0.6, -0.2, 0.5), Math.round(count / 6), 3);
    }
  }

  private firework() {
    const colors = ['#ffc93d', '#72aeff', '#73dcff', '#ffd88e', '#ffffff', '#ff9f32'];
    const c = new THREE.Color(colors[(Math.random() * colors.length) | 0]);
    const pos = new THREE.Vector3((Math.random() - 0.5) * 9, 3.0 + Math.random() * 2.2, -6 + Math.random() * 4);
    this.sparks.burst(pos, 150, { spread: 1, speed: [2.5, 7.5], life: [0.9, 1.9], color: c, color2: new THREE.Color(1, 1, 1), bright: 9, size: 2.4, gravity: 2.4, drag: 2.3 });
    this.sparks.burst(pos, 40, { spread: 1, speed: [0.5, 2.5], life: [0.25, 0.6], color: new THREE.Color(1, 1, 1), bright: 14, size: 3, gravity: 1, drag: 3 });
    this.show.flash = Math.min(0.8, this.show.flash + 0.25);
    this.show.flashColor.copy(c).lerp(new THREE.Color(1, 1, 1), 0.4);
  }

  private onBeat(idx: number, down: boolean) {
    if (this.mode !== 'play' && this.mode !== 'result') return;
    const cy = this.set.cymbals, e = this.show.energy;
    if (e < 0.12) return;
    const hat = cy[cy.length - 1];
    hat.vx += 0.5 + e * 0.9;
    if (down) { const ride = cy[2]; ride.vx += 0.8 + e; ride.vz += (Math.random() - 0.5) * 0.8; }
    if (e > 0.5 && idx % 16 === 0) { cy[0].vx += 3.2; cy[0].vz += 1.2; }
  }

  private applyQuality(q: StageQuality) {
    this.shared.uBeamCount.value = q === 'low' ? 4 : MAX_BEAMS;
    this.rig.beamLimit = q === 'low' ? 4 : MAX_BEAMS;
    this.rig.setSamples(q === 'high' ? 6 : q === 'medium' ? 3 : 1, q !== 'low', q !== 'low');
    this.smoke.setQuality(q);
    this.dust.setCount(q === 'high' ? 1600 : q === 'medium' ? 560 : 160);
    this.sparks.budget = q === 'high' ? 1 : q === 'medium' ? 0.55 : 0.25;
    this.confetti.budget = q === 'high' ? 1 : q === 'medium' ? 0.6 : 0.3;
    const key = this.lights.key;
    const shadows = q !== 'low';
    const size = q === 'high' ? 1024 : 512;
    if (key.castShadow !== shadows || key.shadow.mapSize.x !== size) {
      key.castShadow = shadows;
      key.shadow.mapSize.set(size, size);
      key.shadow.map?.dispose();
      key.shadow.map = null;
    }
    this.resize(true);
    this.publish();
  }

  private resize(force = false) {
    if (this.disposed) return;
    const w = Math.max(2, this.parent.clientWidth || window.innerWidth), h = Math.max(2, this.parent.clientHeight || window.innerHeight);
    const q = this.governor.quality;
    const cap = q === 'high' ? 1.5 : q === 'medium' ? 1.25 : 1;
    // Ограничение площади защищает видеопамять на 4K и Retina, в том числе
    // при одновременном рендере сцены, отражения и гитары на переднем плане.
    const pixels = this.software && this.governor.auto ? 525000 : q==='high' ? 3600000 : q==='medium' ? 2400000 : 1600000;
    const pr = Math.min(Math.sqrt(pixels / (w*h)), Math.min(cap, window.devicePixelRatio || 1) * this.rescueScale);
    const pw = Math.round(w * pr), ph = Math.round(h * pr);
    if (!force && pw === this.width && ph === this.height) return;
    this.width = pw; this.height = ph;
    // Один вызов: setPixelRatio и setSize по очереди пересоздавали буфер холста дважды.
    this.renderer.setDrawingBufferSize(w, h, pr);
    this.post.configure(pw, ph, q, pr > 1.3);
    this.floor.setMirror(q === 'high', pw, ph);
    this.cam.setSize(w, h);
    this.sparks.setViewport(pw, ph);
  }

  private frame = (stamp: number) => {
    if (this.disposed || document.hidden || this.canvas.hidden) return;
    this.raf = requestAnimationFrame(this.frame);
    if (this.rafPrev) this.trackRefresh(stamp - this.rafPrev);
    this.rafPrev = stamp;
    // В программном режиме не ставим в очередь новый 3D-кадр, пока
    // предыдущий ещё рисуется. Лента и ввод обновляются независимо.
    const gl = this.gl;
    if (this.fence) {
      if (gl.clientWaitSync(this.fence,0,0) === gl.TIMEOUT_EXPIRED) return;
      gl.deleteSync(this.fence);
      this.fence = null;
    }
    const lobby = this.mode==='menu' || this.mode==='title';
    const step = this.stride(lobby) * this.refresh;
    if (this.lastFrame && stamp-this.lastFrame < step - this.refresh*.35) return;
    const raw = this.lastFrame ? (stamp - this.lastFrame) / 1000 : step / 1000;
    this.lastFrame = stamp;
    this.avgFrame += (Math.max(.001,raw)-this.avgFrame) * .12;
    // Автокачеству важно не то, как часто рисуется сцена, а успевает ли она за своим шагом:
    // приводим к привычной шкале, где 16,7 мс — «всё вовремя» при любом экране и любом лимите.
    // В меню часы автокачества идут по этой же шкале, вдвое медленнее настоящих: заминки первых секунд
    // после загрузки страницы (сборка шейдеров, текстуры) не должны ронять качество ещё на заставке.
    const paced = Math.max(1/60, raw * (1000/60) / step);
    this.governor.frame(paced, lobby ? paced : raw);
    // автоматика дошла до низкого, а кадр всё равно дольше 40 мс три секунды подряд — рисуем холст вдвое меньше
    if (this.governor.auto && this.governor.quality === 'low' && this.rescueScale === 1) {
      this.slowLowFor = this.governor.frameMs > 40 ? this.slowLowFor + Math.min(raw, 0.5) : 0;
      if (this.slowLowFor > 3) { this.rescueScale = 0.5; this.resize(true); }
    }
    const frameStart = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, raw));
    const travel = Math.min(raw,.18) / .68;
    this.portrait = this.mode==='title' ? Math.min(1,this.portrait+travel) : Math.max(0,this.portrait-travel);
    this.time += Math.min(.15, raw);
    const time = this.time;
    this.timeU.value = time;
    const show = this.show, rig = this.rig;

    this.cam.update(dt, time, show.energy, show.thump);
    const camera = this.cam.camera;
    show.update(dt, this.clock(), time, rig, camera.position);
    rig.haze = 1 + show.smokeBurst * 0.5 + show.energy * 0.15;
    rig.update(dt, time, camera.position, show.agility, 1);

    // зарево за барабанами и лампы усилителей — теми же ореолами
    const warm = show.warm;
    rig.glows.add(this.tmpV.set(0, 1.9, -4.7), .125 * warm, .025 * warm, .01 * warm, 3.4, -1);
    for (const p of this.set.ampGlows) { const f = 0.9 + 0.1 * Math.sin(time * 23 + p.x * 3); rig.glows.add(p, 1.5 * f, 0.62 * f, 0.18 * f, 0.55, 0.3); }
    this.headliner.update(show, rig.glows);
    rig.glows.end();

    // декорация: тарелки, пластик бочки, лента рампы
    for (const c of this.set.cymbals) {
      const w = 13, z = 0.07;
      c.vx += (-w * w * c.ax - 2 * z * w * c.vx) * dt; c.vz += (-w * w * c.az - 2 * z * w * c.vz) * dt;
      c.ax += c.vx * dt; c.az += c.vz * dt;
      c.ax = THREE.MathUtils.clamp(c.ax, -0.5, 0.5); c.az = THREE.MathUtils.clamp(c.az, -0.5, 0.5);
      c.pivot.rotation.set(c.restX + c.ax, 0, c.restZ + c.az);
    }
    this.mats.grille.emissiveIntensity = 0.12 + 0.15 * show.env + 0.25 * show.thump;
    this.set.bassHead.scale.setScalar(LAYOUT.kitScale * (1 + show.thump * 0.03));
    const led = (this.set.ledStrip.material as THREE.MeshBasicMaterial).color;
    led.setRGB(1, .28, .041).lerp(this.tmpC.setRGB(1, .51, .115), 0.5 + 0.5 * Math.sin(time * 0.35)).lerp(show.flashColor, Math.min(0.85, show.flash * 0.8)).multiplyScalar(0.7 + rig.ramp * 2.6);

    // свет
    const dipK = 1 - show.dip * 0.5;
    const L = this.lights;
    const menuShift = this.mode === 'menu' ? 1 : 0;
    L.key.intensity = KEY_I * (0.45 + warm * 0.6);
    L.back.intensity = BACK_I * (0.4 + warm * 1.1);
    const sideL = rig.heads[0].intensity, sideR = rig.heads[3].intensity;
    L.indigo.intensity = SIDE_I * (0.35 + 0.7 * sideL) * dipK;
    L.blue.intensity = SIDE_I * (0.35 + 0.7 * sideR) * dipK;
    L.indigo.color.copy(rig.heads[0].color); L.blue.color.copy(rig.heads[3].color);
    L.ramps.forEach((p) => { p.intensity = 2.5 + rig.ramp * 9; p.color.copy(rig.rampColor); });
    L.hemi.intensity = HEMI_I * dipK * (0.9 + show.energy * 0.25);

    const sl = this.smokeLight;
    // общий свет в дыму держим невысоким: на тёмном фоне лучи и предметы читаются лучше (в том числе на низком качестве)
    const eK = 0.72 + 0.2 * (this.mode === 'play' ? show.energy : 0.5);
    sl.uAmbient.value.setRGB(.009, .014, .046).multiplyScalar(eK * dipK);
    sl.uWarm.value.setRGB(1.0, .386, .084).multiplyScalar(warm * .34);
    sl.uIndigo.value.copy(rig.heads[0].color).multiplyScalar(0.14 * (0.3 + sideL) * dipK * (menuShift ? 0.6 : 1));
    sl.uBlue.value.copy(rig.heads[3].color).multiplyScalar(0.14 * (0.3 + sideR) * dipK);
    sl.uFlash.value.copy(show.flashColor).multiplyScalar(show.flash * 0.05);
    sl.uWarmPos.value.x += ((menuShift ? 1.2 : 0) - sl.uWarmPos.value.x) * Math.min(1, dt * 2);
    this.smoke.density = 1.03 + show.smokeBurst * 0.46 + show.energy * 0.04;
    this.smoke.update();

    const fp = this.floor.uniforms.uPoints.value as THREE.Vector4[], fc = this.floor.uniforms.uPointColors.value as THREE.Vector3[];
    fp[0].set(0, 2.0, -4.3, 3.6); fc[0].set(1, .54, .2).multiplyScalar(warm * 2.2);
    fp[1].set(L.ramps[0].position.x, 0.75, L.ramps[0].position.z, 1.7); fc[1].set(rig.rampColor.r, rig.rampColor.g, rig.rampColor.b).multiplyScalar(0.5 + rig.ramp * 1.6);
    fp[2].set(L.ramps[1].position.x, 0.75, L.ramps[1].position.z, 1.7); fc[2].copy(fc[1]);
    fp[3].set(0, 5, 1.2, 5); fc[3].set(1.0, 0.66, 0.42).multiplyScalar(0.5 + warm * 0.5);
    (this.floor.uniforms.uAmbient.value as THREE.Color).setRGB(.091, .108, .2).multiplyScalar(dipK);

    // финальный проход
    const pu = this.post.uniforms;
    (pu.uFlash.value as THREE.Color).copy(show.flashColor).multiplyScalar(show.flash * 0.022);
    // чем больше света на сцене, тем чуть ниже экспозиция — как у оператора на концерте
    let load = 0;
    for (const h of rig.heads) load += h.intensity;
    const expo = 0.85 / (1 + 0.07 * Math.max(0, load - 4.5) + rig.blinder * 0.12);
    pu.uExposure.value += (expo - pu.uExposure.value) * Math.min(1, dt * 4);
    pu.uDip.value = show.dip;
    (pu.uDipTint.value as THREE.Color).setRGB(show.dipWrong ? 1.0 : 0.55, show.dipWrong ? 0.42 : 0.72, show.dipWrong ? 0.45 : 1.0);
    pu.uLaneGuard.value += ((this.mode === 'play' ? 1 : 0) - pu.uLaneGuard.value) * Math.min(1, dt * 2.5);

    // салют
    if (time < this.fireworksUntil && time >= this.nextFirework) { this.firework(); this.nextFirework = time + 0.28 + Math.random() * 0.42; }
    this.sparks.update(dt, time);
    this.dust.setPixel(this.height / (2 * Math.tan((camera.fov * Math.PI) / 360)));

    // отрисовка
    const r = this.renderer;
    r.info.reset();
    const dp = this.depth;
    dp.uDepthClip.value = 0;
    if (this.floor.mirrorOn) this.floor.renderMirror(r, this.scene, camera, [this.smoke.group, this.dust.points]);
    // первый проход — предметы; после него в текстуре лежит глубина сцены
    camera.layers.set(0);
    r.setRenderTarget(this.post.target);
    r.clear();
    r.render(this.scene, camera);
    // второй проход — лучи, дым, искры, ореолы поверх, уже зная, где предметы
    const depthTex = this.post.depth;
    dp.tDepth.value = depthTex;
    dp.uDepthClip.value = depthTex ? 1 : 0;
    dp.uInvRes.value.set(1 / this.width, 1 / this.height);
    dp.uProjInv.value.copy(camera.projectionMatrixInverse);
    camera.layers.set(FX_LAYER);
    r.autoClear = false;
    r.render(this.scene, camera);
    r.autoClear = true;
    camera.layers.set(0);
    if (this.portrait>0) {
      this.instrument ??= new Instrument(this.envRT?.texture ?? null, this.software);
      const ease=this.portrait*this.portrait*(3-2*this.portrait);
      this.instrument.render(r,this.width,this.height,time,ease);
      pu.tGuitar.value=this.instrument.target.texture;
      pu.uPortrait.value=ease;
    } else {
      if (pu.uPortrait.value>0) this.instrument?.target.setSize(1,1);
      pu.uPortrait.value=0;
      pu.tGuitar.value=null;
    }
    this.post.render(time);
    if (this.software) {
      this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
      gl.flush();
    }
    if (this.syncGpu) { r.getContext().finish(); const ms = performance.now() - frameStart; this.renderMs += (ms - this.renderMs) * 0.05; this.probe.renderMs = Math.round(this.renderMs * 100) / 100; }
    this.draws = r.info.render.calls; this.tris = r.info.render.triangles;

    if (time - this.statAt > 0.5) { this.statAt = time; this.publish(); }
  };
}
