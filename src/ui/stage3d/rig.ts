// Световой риг: движущиеся головы на фермах, объёмные лучи, блайндеры, лампы рампы и ореолы ламп.
// Луч — не «конус с прозрачностью», а честный расчёт: для каждого пикселя ищем отрезок взгляда внутри конуса
// и складываем по нему свет, рассеянный дымом. Поэтому края мягкие сами собой, а в центре луч плотнее.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MAX_BEAMS, SCENE_DEPTH_GLSL, type BeamShared, type SceneDepth, type StageMaterials } from './materials';
import { LAYOUT } from './set';

export interface Head {
  index: number;
  kind: 'top' | 'side' | 'floor';
  /** точка крепления (верх корпуса у подвесных, низ у напольных) */
  pos: THREE.Vector3;
  size: number;
  /** струна, на которую голова отзывается (0 — ни на какую) */
  string: number;
  /** очередь включения по энергии: 0 — горит всегда */
  order: number;
  /** −1 слева … +1 справа */
  u: number;
  // цели (их ставит световая программа)
  tPan: number; tTilt: number; tInt: number; tZoom: number; tColor: THREE.Color;
  // текущее состояние
  pan: number; tilt: number; vPan: number; vTilt: number;
  intensity: number; zoom: number; color: THREE.Color;
  /** короткая добавка яркости от попадания */
  kick: number;
  /** множитель этой добавки (ставит световая программа: чем больше лучей горит, тем он меньше) */
  kickGain: number;
  axis: THREE.Vector3;
  lens: THREE.Vector3;
  beam: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
}

const BEAM_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const BEAM_FRAG = /* glsl */ `
uniform vec3 uApex;
uniform vec3 uAxis;
uniform float uCos2;
uniform float uTan;
uniform float uS0;
uniform float uLen;
uniform vec3 uColor;
uniform float uTime;
uniform float uHaze;
uniform sampler2D uNoise;
varying vec3 vWorld;
#ifdef DEPTH_CLIP
${SCENE_DEPTH_GLSL}
#endif

void main() {
  vec3 O = cameraPosition;
  vec3 V = normalize(vWorld - O);
  vec3 CO = O - uApex;
  float vd = dot(V, uAxis);
  float cd = dot(CO, uAxis);
  float a = vd * vd - uCos2;
  float b = 2.0 * (vd * cd - dot(V, CO) * uCos2);
  float c = cd * cd - dot(CO, CO) * uCos2;
  if (abs(a) < 1e-6) a = a < 0.0 ? -1e-6 : 1e-6;
  float disc = b * b - 4.0 * a * c;
  if (disc <= 0.0) discard;
  float sq = sqrt(disc);
  float t1 = (-b - sq) / (2.0 * a);
  float t2 = (-b + sq) / (2.0 * a);
  if (t1 > t2) { float tmp = t1; t1 = t2; t2 = tmp; }
  float tA; float tB;
  if (a < 0.0) { tA = t1; tB = t2; }            // взгляд поперёк конуса: внутри — между корнями
  else if (vd > 0.0) { tA = t2; tB = 1e5; }     // взгляд вдоль луча
  else { tA = -1e5; tB = t1; }                  // взгляд навстречу лучу
  // обрезка по длине луча
  float sA = uS0; float sB = uS0 + uLen;
  if (abs(vd) > 1e-4) {
    float ta = (sA - cd) / vd; float tb = (sB - cd) / vd;
    tA = max(tA, min(ta, tb)); tB = min(tB, max(ta, tb));
  } else if (cd < sA || cd > sB) discard;
  // обрезка по полу (сцена стоит на y = 0); работает и для отражённой камеры из-под пола
  if (V.y < -1e-4) tB = min(tB, -O.y / V.y);
  else if (O.y < 0.0) tA = max(tA, -O.y / max(V.y, 1e-4));
  tA = max(tA, 0.0);
  #ifdef DEPTH_CLIP
    // луч кончается на первом же предмете: за барабанами его не видно, барабаны — силуэтом на его фоне
    tB = min(tB, sceneDistance());
  #endif
  float len = tB - tA;
  if (len <= 0.0) discard;

  float jitter = .5;
  #ifdef NOISE
    jitter += .76 * (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - .5);
  #endif
  float acc = 0.0;
  for (int i = 0; i < SAMPLES; i++) {
    float t = tA + len * (float(i) + jitter) / float(SAMPLES);
    vec3 P = O + V * t;
    vec3 rel = P - uApex;
    float s = dot(rel, uAxis);
    float r = length(rel - uAxis * s);
    float x = r / max(s * uTan, 1e-4);
    float prof = exp(-x * x * 1.7) * smoothstep(1.0, 0.72, x);
    float along = (s - uS0) / uLen;
    // яркость падает с расстоянием от линзы одинаково для узкого и широкого луча
    float fall = pow(1.0 / (1.0 + (s - uS0) / 1.5), 1.2) * smoothstep(1.0, 0.62, along) * smoothstep(0.0, 0.012, along);
    #ifdef NOISE
      float n1 = texture2D(uNoise, P.xz * 0.085 + vec2(P.y * 0.06 + uTime * 0.013, uTime * 0.007)).r;
      float n2 = texture2D(uNoise, P.xy * 0.21 + vec2(-uTime * 0.021, P.z * 0.13 + uTime * 0.012)).g;
      float dens = .28 + 2.15 * smoothstep(.24,.83,n1*.4+n2*.6);
      // Дым и гобо. Несколько светящихся дорожек расходятся от линзы.
      vec3 lateral = normalize(cross(uAxis,vec3(0.,0.,1.)));
      float slice = dot(rel,lateral) / max(s*uTan,.001);
      float bands = .5 + .5*cos(slice*21.+uTime*1.35);
      dens *= .76 + .48*bands;
    #else
      float dens = 1.0;
    #endif
    acc += prof * fall * dens;
  }
  // дым рассеивает свет вперёд: луч, идущий на зрителя, ярче
  float phase = 0.7 + 0.8 * pow(clamp(-vd * 0.5 + 0.5, 0.0, 1.0), 6.0);
  float glow = acc * len / float(SAMPLES) * phase * uHaze;
  gl_FragColor = vec4(uColor * glow, 1.0);
}`;

const GLOW_VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec4 iColor;   // rgb — цвет × яркость, a — размер в метрах
attribute float iStreak;
varying vec2 vUv;
varying vec3 vColor;
varying float vStreak;
void main() {
  vec4 mv = viewMatrix * vec4(iPos, 1.0);
  vec2 q = position.xy * vec2(1.0 + max(iStreak, 0.0) * 2.6, 1.0);
  mv.xy += q * iColor.a;
  mv.z += 0.2;
  gl_Position = projectionMatrix * mv;
  vUv = q;
  vColor = iColor.rgb;
  vStreak = iStreak;
}`;

const GLOW_FRAG = /* glsl */ `
varying vec2 vUv;
varying vec3 vColor;
varying float vStreak;
void main() {
  float r = length(vUv);
  float core = exp(-r * r * 46.0);
  float halo = pow(max(0.0, 1.0 - r), 3.2) * 0.3;
  float streak = exp(-abs(vUv.y) * 40.0) * exp(-abs(vUv.x) * 1.9) * max(vStreak, 0.0) * 0.45;
  float g = core + halo + streak;
  // отрицательный streak — мягкое пятно без яркой сердцевины (зарево в дыму)
  if (vStreak < -0.5) g = pow(max(0.0, 1.0 - r), 2.4) * 0.5;
  if (g < 0.0015) discard;
  gl_FragColor = vec4(vColor * g, 1.0);
}`;

/** Ореолы ламп: все светящиеся точки сцены одним вызовом отрисовки. */
export class Glows {
  readonly mesh: THREE.Mesh;
  private pos: THREE.InstancedBufferAttribute;
  private col: THREE.InstancedBufferAttribute;
  private streak: THREE.InstancedBufferAttribute;
  private geo: THREE.InstancedBufferGeometry;
  count = 0;
  constructor(readonly capacity = 64) {
    const plane = new THREE.PlaneGeometry(2, 2);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.attributes.position);
    this.pos = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    this.col = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.streak = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    for (const a of [this.pos, this.col, this.streak]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPos', this.pos);
    geo.setAttribute('iColor', this.col);
    geo.setAttribute('iStreak', this.streak);
    geo.instanceCount = 0;
    this.geo = geo;
    const mat = new THREE.ShaderMaterial({ vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true, transparent: true });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 50;
  }
  begin() { this.count = 0; }
  add(p: THREE.Vector3, r: number, g: number, b: number, size: number, streak = 0) {
    if (this.count >= this.capacity) return;
    const i = this.count++;
    this.pos.setXYZ(i, p.x, p.y, p.z);
    this.col.setXYZW(i, r, g, b, size);
    this.streak.setX(i, streak);
  }
  end() {
    this.geo.instanceCount = this.count;
    this.pos.needsUpdate = this.col.needsUpdate = this.streak.needsUpdate = true;
  }
  dispose() { this.geo.dispose(); (this.mesh.material as THREE.Material).dispose(); }
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
const _e = new THREE.Euler(), _v = new THREE.Vector3(), _c = new THREE.Color();
const DOWN = new THREE.Vector3(0, -1, 0);
/** во сколько раз луч в дыму ярче «единичной» яркости головы */
const BEAM_GAIN = 2.65;

export class Rig {
  readonly group = new THREE.Group();
  readonly heads: Head[] = [];
  readonly glows = new Glows(72);
  /** сколько лучей рисуем (качество low — 4) */
  beamLimit = MAX_BEAMS;
  /** яркость блайндеров, ламп рампы, ленты (ставит световая программа) */
  blinder = 0;
  ramp = 0.5;
  rampColor = new THREE.Color('#ffa94b');
  haze = 1;
  private yokes: THREE.InstancedMesh;
  private bodies: THREE.InstancedMesh;
  private lenses: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh;
  private lampPos: THREE.Vector3[] = [];
  private blinderLamps = 0;
  private beamGeo: THREE.BufferGeometry;
  private time = { value: 0 };
  private hazeU = { value: 1 };
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  readonly rampPoints: THREE.Vector3[] = [];
  readonly blinderPoints: THREE.Vector3[] = [];

  private depthClip = false;

  constructor(private shared: BeamShared, m: StageMaterials, noise: THREE.Texture, samples: number, depth: SceneDepth) {
    const A = LAYOUT.arch, S = LAYOUT.side, ts = LAYOUT.trussSize;
    const topY = A.h - 0.02;
    const spec: Omit<Head, 'index' | 'beam' | 'tPan' | 'tTilt' | 'tInt' | 'tZoom' | 'tColor' | 'pan' | 'tilt' | 'vPan' | 'vTilt' | 'intensity' | 'zoom' | 'color' | 'kick' | 'kickGain' | 'axis' | 'lens' | 'u'>[] = [
      { kind: 'side', pos: new THREE.Vector3(-5.1, topY - 1.22, -0.3), size: 1.4, string: 0, order: 0 },
      { kind: 'top', pos: new THREE.Vector3(-1.3, topY, A.z), size: 1, string: 4, order: 0 },
      { kind: 'top', pos: new THREE.Vector3(1.3, topY, A.z), size: 1, string: 3, order: 0 },
      { kind: 'side', pos: new THREE.Vector3(5.1, topY - 1.22, -0.3), size: 1.4, string: 0, order: 0 },
      { kind: 'top', pos: new THREE.Vector3(-2.6, topY, A.z), size: 1, string: 5, order: 1 },
      { kind: 'top', pos: new THREE.Vector3(2.6, topY, A.z), size: 1, string: 2, order: 1 },
      { kind: 'top', pos: new THREE.Vector3(-3.8, topY, A.z), size: 1, string: 6, order: 2 },
      { kind: 'top', pos: new THREE.Vector3(3.8, topY, A.z), size: 1, string: 1, order: 2 },
      { kind: 'floor', pos: new THREE.Vector3(-1.25, 0.36, -4.95), size: 0.9, string: 0, order: 3 },
      { kind: 'floor', pos: new THREE.Vector3(1.25, 0.36, -4.95), size: 0.9, string: 0, order: 3 },
      { kind: 'floor', pos: new THREE.Vector3(-3.2, 0.36, -4.85), size: 0.9, string: 0, order: 4 },
      { kind: 'floor', pos: new THREE.Vector3(3.2, 0.36, -4.85), size: 0.9, string: 0, order: 4 },
    ];
    void S; void ts;

    // корпус прибора: основание, вилка, голова, линза
    const baseParts: THREE.BufferGeometry[] = [];
    const yokeGeo = mergeGeometries([
      new THREE.BoxGeometry(0.4, 0.05, 0.13).translate(0, -0.03, 0),
      new THREE.BoxGeometry(0.045, 0.34, 0.12).translate(0.18, -0.2, 0),
      new THREE.BoxGeometry(0.045, 0.34, 0.12).translate(-0.18, -0.2, 0),
    ].map((g) => g.toNonIndexed()))!;
    const bodyGeo = mergeGeometries([
      new THREE.CylinderGeometry(0.135, 0.12, 0.34, 18).translate(0, -0.03, 0),
      new THREE.CylinderGeometry(0.152, 0.152, 0.05, 18).translate(0, -0.2, 0),
      new THREE.BoxGeometry(0.2, 0.07, 0.2).translate(0, 0.16, 0),
      new THREE.CylinderGeometry(0.03, 0.03, 0.33, 8).rotateZ(Math.PI / 2).translate(0, 0, 0),
      ...Array.from({length: 5}, (_,i) => new THREE.CylinderGeometry(.141,.141,.01,24).translate(0,-.13+i*.05,0)),
      new THREE.TorusGeometry(.131,.012,5,24).rotateX(Math.PI/2).translate(0,-.225,0),
    ].map((g) => g.toNonIndexed()))!;
    const lensGeo = new THREE.CircleGeometry(0.128, 24).rotateX(Math.PI / 2).translate(0, -0.2265, 0);
    this.geos.push(yokeGeo, bodyGeo, lensGeo);

    // конус для отрисовки луча: единичный, чуть шире настоящего; верх в нуле, уходит по −Y
    this.beamGeo = new THREE.CylinderGeometry(0.2, 1, 1, 28, 1, false).translate(0, -0.5, 0);
    this.geos.push(this.beamGeo);

    const lensMat = m.lens;
    this.yokes = new THREE.InstancedMesh(yokeGeo, m.blackMetal, spec.length);
    this.bodies = new THREE.InstancedMesh(bodyGeo, m.blackMetal, spec.length);
    this.lenses = new THREE.InstancedMesh(lensGeo, lensMat, spec.length);
    for (const im of [this.yokes, this.bodies, this.lenses]) { im.frustumCulled = false; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); }
    this.yokes.castShadow = this.bodies.castShadow = true;

    spec.forEach((sp, index) => {
      const mat = new THREE.ShaderMaterial({
        vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG,
        defines: { SAMPLES: samples, NOISE: '' },
        uniforms: {
          uApex: { value: new THREE.Vector3() }, uAxis: { value: new THREE.Vector3(0, -1, 0) },
          uCos2: { value: 0.99 }, uTan: { value: 0.1 }, uS0: { value: 1 }, uLen: { value: 10 },
          uColor: { value: new THREE.Vector3() }, uTime: this.time, uHaze: this.hazeU, uNoise: { value: noise }, ...depth,
        },
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation,
        transparent: true, depthWrite: false, depthTest: true, side: THREE.FrontSide,
      });
      this.mats.push(mat);
      const beam = new THREE.Mesh(this.beamGeo, mat);
      beam.frustumCulled = false; beam.matrixAutoUpdate = false; beam.renderOrder = 30;
      this.group.add(beam);
      const head: Head = {
        ...sp, index, u: THREE.MathUtils.clamp(sp.pos.x / 3.8, -1.5, 1.5),
        tPan: 0, tTilt: 0.3, tInt: 0, tZoom: 0.1, tColor: new THREE.Color('#ffffff'),
        pan: 0, tilt: 0.3, vPan: 0, vTilt: 0, intensity: 0, zoom: 0.1, color: new THREE.Color('#ffffff'), kick: 0, kickGain: 1,
        axis: new THREE.Vector3(0, -1, 0), lens: new THREE.Vector3(), beam,
      };
      this.heads.push(head);
      // основание и подвес
      const up = sp.kind === 'floor' ? -1 : 1;
      baseParts.push(new THREE.BoxGeometry(0.34 * sp.size, 0.11 * sp.size, 0.3 * sp.size).translate(sp.pos.x, sp.pos.y - up * 0.055 * sp.size, sp.pos.z).toNonIndexed());
      if (sp.kind === 'top') {
        for (const dx of [-0.1, 0.1]) baseParts.push(new THREE.CylinderGeometry(0.02, 0.02, 0.2, 6).translate(sp.pos.x + dx, sp.pos.y + 0.09, sp.pos.z).toNonIndexed());
      } else if (sp.kind === 'side') {
        baseParts.push(new THREE.CylinderGeometry(0.028, 0.028, 1.26, 6).translate(sp.pos.x, sp.pos.y + 0.62, sp.pos.z).toNonIndexed());
      } else {
        baseParts.push(new THREE.BoxGeometry(0.56, sp.pos.y, 0.46).translate(sp.pos.x, sp.pos.y / 2, sp.pos.z).toNonIndexed());
      }
    });

    // блайндеры: два корпуса по четыре лампы на балке, смотрят на зрителя
    const lampGeo = new THREE.CircleGeometry(1,24);
    this.geos.push(lampGeo);
    const lampMat = m.lens;
    const lampXf: THREE.Matrix4[] = [];
    for (const s of [-1, 1]) {
      const bx = s * 3.22, by = topY - 0.34, bz = A.z + 0.2;
      baseParts.push(new THREE.BoxGeometry(0.5, 0.5, 0.18).rotateX(0.16).translate(bx, by, bz).toNonIndexed());
      baseParts.push(new THREE.CylinderGeometry(0.02, 0.02, 0.2, 6).translate(bx, by + 0.32, bz - 0.04).toNonIndexed());
      for (const ix of [-1, 1]) for (const iy of [-1, 1]) {
        const p = new THREE.Vector3(bx + ix * 0.12, by + iy * 0.12 + 0.01 * iy, bz + 0.095 - iy * 0.02);
        this.blinderPoints.push(p);
        lampXf.push(new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromEuler(new THREE.Euler(0.16, 0, 0)), new THREE.Vector3(0.092, 0.092, 0.026)));
        this.lampPos.push(p);
      }
    }
    this.blinderLamps = lampXf.length;
    // лампы рампы: по паре тёплых ламп на передних углах подиума
    const R = LAYOUT.riser;
    for (const s of [-1, 1]) for (const k of [0, 1]) {
      const p = new THREE.Vector3(s * (R.w / 2 - 0.3 - k * 0.27), R.h + 0.15, R.z + R.d / 2 - 0.2);
      this.rampPoints.push(p);
      lampXf.push(new THREE.Matrix4().compose(p, new THREE.Quaternion(), new THREE.Vector3(0.085, 0.085, 0.085)));
      this.lampPos.push(p);
      baseParts.push(new THREE.CylinderGeometry(.08,.095,.09,12).translate(p.x, R.h + .045, p.z).toNonIndexed());
      baseParts.push(new THREE.CylinderGeometry(.094,.103,.133,20).rotateX(Math.PI/2).translate(p.x,p.y,p.z-.07).toNonIndexed());
    }
    this.lamps = new THREE.InstancedMesh(lampGeo, lampMat, lampXf.length);
    lampXf.forEach((mx, i) => { this.lamps.setMatrixAt(i, mx); this.lamps.setColorAt(i, _c.setRGB(1, 1, 1)); });
    this.lamps.frustumCulled = false;

    const baseGeo = mergeGeometries(baseParts)!;
    baseParts.forEach((g) => g.dispose());
    this.geos.push(baseGeo);
    const bases = new THREE.Mesh(baseGeo, m.blackMetal);
    bases.castShadow = true; bases.matrixAutoUpdate = false;
    for (let i = 0; i < spec.length; i++) this.lenses.setColorAt(i, _c.setRGB(1, 1, 1));
    this.group.add(bases, this.yokes, this.bodies, this.lenses, this.lamps, this.glows.mesh);
  }

  /** samples — выборок вдоль луча, noise — «пыль» в луче, depthClip — обрезать по глубине сцены (нужна текстура глубины). */
  setSamples(samples: number, noise: boolean, depthClip: boolean) {
    this.depthClip = depthClip;
    for (const h of this.heads) {
      const m = h.beam.material;
      const d = m.defines as Record<string, unknown>;
      if (d.SAMPLES === samples && ('NOISE' in d) === noise && ('DEPTH_CLIP' in d) === depthClip) continue;
      d.SAMPLES = samples;
      if (noise) d.NOISE = ''; else delete d.NOISE;
      if (depthClip) { d.DEPTH_CLIP = ''; m.side = THREE.BackSide; m.depthTest = false; } else { delete d.DEPTH_CLIP; m.side = THREE.FrontSide; m.depthTest = true; }
      m.needsUpdate = true;
    }
  }

  /** Направить голову в мировую точку (ставит цели поворота). */
  aimAt(h: Head, x: number, y: number, z: number) {
    _v.set(x - h.pos.x, y - (h.pos.y + (h.kind === 'floor' ? 0.41 : -0.41) * h.size), z - h.pos.z).normalize();
    this.aimDir(h, _v.x, _v.y, _v.z);
  }

  /** Направить голову вдоль мирового направления. */
  aimDir(h: Head, dx: number, dy: number, dz: number) {
    const l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    if (h.kind === 'floor') { dy = -dy; dz = -dz; }
    h.tTilt = Math.acos(THREE.MathUtils.clamp(-dy, -1, 1));
    if (Math.hypot(dx, dz) > 1e-3) {
      let pan = Math.atan2(dx, dz);
      // ближайший оборот к текущему углу: голова не крутится «через спину»
      while (pan - h.pan > Math.PI) pan -= Math.PI * 2;
      while (pan - h.pan < -Math.PI) pan += Math.PI * 2;
      h.tPan = pan;
    }
  }

  /** Толчок головам (попадание): лучи дёргаются. */
  jolt(h: Head, dPan: number, dTilt: number) { h.vPan += dPan; h.vTilt += dTilt; }

  update(dt: number, time: number, camera: THREE.Vector3, agility: number, flicker: number) {
    this.time.value = time;
    this.hazeU.value = this.haze;
    const w = 3.2 + agility * 7.5, damp = 2 * 0.92 * w;
    const g = this.glows;
    g.begin();
    for (const h of this.heads) {
      // пружина поворота: у настоящих голов есть инерция
      h.vPan += (w * w * (h.tPan - h.pan) - damp * h.vPan) * dt;
      h.vTilt += (w * w * (h.tTilt - h.tilt) - damp * h.vTilt) * dt;
      h.pan += h.vPan * dt; h.tilt += h.vTilt * dt;
      h.kick = Math.max(0, h.kick - dt * 5.5);
      const target = h.index < this.beamLimit ? h.tInt + h.kick * h.kickGain : 0;
      h.intensity += (target - h.intensity) * (1 - Math.exp(-dt * (target > h.intensity ? 26 : 9)));
      h.zoom += (h.tZoom - h.zoom) * (1 - Math.exp(-dt * 5));
      h.color.lerp(h.tColor, 1 - Math.exp(-dt * 6));

      const flip = h.kind === 'floor';
      // вилка
      _q.setFromEuler(_e.set(flip ? Math.PI : 0, 0, 0, 'XYZ'));
      const qPan = new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, h.pan);
      _q.multiply(qPan);
      _p.set(0, -0.11 * h.size, 0);
      if (flip) _p.y = 0.11 * h.size;
      _p.add(h.pos);
      _m.compose(_p, _q, _s.setScalar(h.size));
      this.yokes.setMatrixAt(h.index, _m);
      // голова
      const qTilt = new THREE.Quaternion().setFromAxisAngle(_v.set(1, 0, 0), -h.tilt);
      const qHead = _q.clone().multiply(qTilt);
      const pivot = new THREE.Vector3(0, -0.3 * h.size, 0).applyQuaternion(_q).add(_p);
      _m.compose(pivot, qHead, _s.setScalar(h.size));
      this.bodies.setMatrixAt(h.index, _m);
      this.lenses.setMatrixAt(h.index, _m);
      h.axis.copy(DOWN).applyQuaternion(qHead).normalize();
      h.lens.copy(h.axis).multiplyScalar(0.2265 * h.size).add(pivot);

      // луч
      const I = h.intensity;
      const r0 = 0.118 * h.size;
      const tan = Math.tan(h.zoom);
      const s0 = r0 / tan;
      let len = 17;
      if (h.axis.y < -0.12) len = THREE.MathUtils.clamp((h.lens.y / -h.axis.y) / 0.6, 5, 30);
      const on = I > 0.004;
      h.beam.visible = on;
      const u = h.beam.material.uniforms;
      (u.uApex.value as THREE.Vector3).copy(h.axis).multiplyScalar(-s0).add(h.lens);
      (u.uAxis.value as THREE.Vector3).copy(h.axis);
      const cos = Math.cos(h.zoom);
      u.uCos2.value = cos * cos; u.uTan.value = tan; u.uS0.value = s0; u.uLen.value = len;
      const bg = I * BEAM_GAIN;
      (u.uColor.value as THREE.Vector3).set(h.color.r * bg, h.color.g * bg, h.color.b * bg);
      if (on) {
        const rEnd = Math.max((r0 + len * tan) * 1.1, r0 * 5.5);
        h.beam.matrix.compose(h.lens, qHead, _s.set(rEnd, len, rEnd));
        h.beam.matrixWorld.copy(h.beam.matrix);
        // камера внутри конуса — рисуем изнанку без проверки глубины, иначе луч пропадёт
        _v.copy(camera).sub(h.lens);
        const sc = _v.dot(h.axis);
        const rc = Math.sqrt(Math.max(0, _v.lengthSq() - sc * sc));
        const inside = sc > -0.3 && sc < len + 0.3 && rc < (rEnd * (0.2 + 0.8 * Math.max(0, sc) / len)) + 0.4;
        // с обрезкой по глубине всегда рисуем изнанку конуса без проверки глубины — шейдер обрежет сам
        if (!this.depthClip) {
          const side = inside ? THREE.BackSide : THREE.FrontSide;
          if (h.beam.material.side !== side) { h.beam.material.side = side; h.beam.material.depthTest = !inside; }
        }
      }
      // общие данные для света на предметах и на полу
      this.shared.uBeamApex.value[h.index].copy(u.uApex.value as THREE.Vector3);
      this.shared.uBeamAxis.value[h.index].set(h.axis.x, h.axis.y, h.axis.z, cos);
      // на предметы луч светит так, будто в 1 м от линзы он «I»: приводим к закону обратных квадратов мягко
      const lit = I * 2.8;
      this.shared.uBeamColor.value[h.index].set(h.color.r * lit, h.color.g * lit, h.color.b * lit);

      // линза и ореол: чем точнее голова смотрит в камеру, тем ярче блик
      const facing = _v.copy(camera).sub(h.lens).normalize().dot(h.axis);
      // линза светится цветом луча (не выгорает в белый круг); белая сердцевина — у ореола
      const lensI = 0.08 + I * 6.2;
      this.lenses.setColorAt(h.index, _c.setRGB(h.color.r * lensI + I * 1.28, h.color.g * lensI + I * 1.28, h.color.b * lensI + I * 1.28));
      const vis = THREE.MathUtils.smoothstep(facing, -0.35, 0.25);
      // блик — только когда луч идёт почти точно в объектив
      const flare = THREE.MathUtils.smoothstep(facing, 0.93, 0.9985);
      const gi = I * (0.5 * vis + 0.5 * Math.max(0, facing) + 2.4 * flare);
      if (gi > 0.01) g.add(h.lens, h.color.r * gi + gi * 0.22, h.color.g * gi + gi * 0.22, h.color.b * gi + gi * 0.22, (0.46 + flare * 0.7) * h.size, 0.2 + flare * 0.55);
    }
    this.yokes.instanceMatrix.needsUpdate = true;
    this.bodies.instanceMatrix.needsUpdate = true;
    this.lenses.instanceMatrix.needsUpdate = true;
    if (this.lenses.instanceColor) this.lenses.instanceColor.needsUpdate = true;

    // блайндеры и рампа
    const bl = this.blinder;
    for (let i = 0; i < this.lampPos.length; i++) {
      if (i < this.blinderLamps) {
        const v = .16 + bl*22;
        this.lamps.setColorAt(i, _c.setRGB(v, v * 0.72, v * 0.4));
        if (bl > 0.02) g.add(this.lampPos[i], bl * 2.2, bl * 1.45, bl * 0.7, 0.4 + bl * 0.35, 0.3);
        else g.add(this.lampPos[i], 0.05, 0.03, 0.015, 0.3, 0);
      } else {
        const fl = 1 + flicker * 0.06 * Math.sin(time * 31 + i * 2.1);
        const v = (1.85 + this.ramp * 8.6) * fl;
        const c = this.rampColor;
        this.lamps.setColorAt(i, _c.setRGB(c.r * v + 0.2, c.g * v + 0.1, c.b * v));
        const gv = (.3 + this.ramp * 1.27) * fl;
        g.add(this.lampPos[i], c.r * gv, c.g * gv, c.b * gv, 0.62 + this.ramp * 0.35, 0.25);
      }
    }
    if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
  }

  dispose() {
    this.geos.forEach((g) => g.dispose());
    this.mats.forEach((m) => m.dispose());
    this.glows.dispose();
  }
}
