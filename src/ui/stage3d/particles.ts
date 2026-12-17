// Частицы: пылинки (загораются, когда через них проходит луч), искры (попадания, холодные фонтаны, салют)
// и конфетти. Движение каждой искры считает видеокарта по формуле от времени рождения — процессор только
// записывает, где и когда искра родилась.
import * as THREE from 'three';
import { BEAM_UNIFORMS_GLSL, MAX_BEAMS, type BeamShared } from './materials';
import { rng } from './textures';

// ───────────────────────── пылинки ─────────────────────────

const DUST_VERT = /* glsl */ `
${BEAM_UNIFORMS_GLSL}
attribute vec3 aSeed;
uniform float uTime;
uniform float uPixel;
uniform vec3 uAmbient;
varying vec3 vColor;
void main() {
  vec3 p = position;
  p.x += sin(uTime * (0.11 + aSeed.x * 0.2) + aSeed.y * 40.0) * 0.6;
  p.y += sin(uTime * (0.09 + aSeed.y * 0.17) + aSeed.z * 31.0) * 0.4;
  p.z += cos(uTime * (0.1 + aSeed.z * 0.15) + aSeed.x * 17.0) * 0.6;
  vec3 light = uAmbient;
  for (int i = 0; i < ${MAX_BEAMS}; i++) {
    if (i >= uBeamCount) break;
    vec3 toP = p - uBeamApex[i];
    float d = length(toP);
    float cw = uBeamAxis[i].w;
    float cone = smoothstep(cw - (1.0 - cw) * 0.6, cw + (1.0 - cw) * 0.5, dot(toP / d, uBeamAxis[i].xyz));
    light += uBeamColor[i] * (cone / (1.0 + d * d * 0.02));
  }
  float tw = 0.55 + 0.45 * sin(uTime * (1.5 + aSeed.x * 5.0) + aSeed.y * 100.0);
  vColor = light * tw;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uPixel * (0.012 + aSeed.z * 0.024) / -mv.z, 1.0, 12.0);
}`;

const DUST_FRAG = /* glsl */ `
varying vec3 vColor;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float a = max(0.0, 1.0 - dot(q, q));
  gl_FragColor = vec4(vColor * a * a, 1.0);
}`;

export class Dust {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private total: number;
  constructor(shared: BeamShared, time: { value: number }, total = 800) {
    this.total = total;
    const rand = rng(31337);
    const pos = new Float32Array(total * 3), seed = new Float32Array(total * 3);
    for (let i = 0; i < total; i++) {
      pos.set([(rand() - 0.5) * 15, 0.3 + rand() * 5.2, -6 + rand() * 10], i * 3);
      seed.set([rand(), rand(), rand()], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
    const mat = new THREE.ShaderMaterial({
      vertexShader: DUST_VERT, fragmentShader: DUST_FRAG,
      uniforms: { ...shared, uTime: time, uPixel: { value: 1000 }, uAmbient: { value: new THREE.Color(.036,.029,.02) } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 40;
  }
  setCount(n: number) { this.points.geometry.setDrawRange(0, Math.min(n, this.total)); this.points.visible = n > 0; }
  setPixel(v: number) { this.points.material.uniforms.uPixel.value = v; }
  dispose() { this.points.geometry.dispose(); this.points.material.dispose(); }
}

// ───────────────────────── искры ─────────────────────────

const SPARK_VERT = /* glsl */ `
attribute vec3 aP0;
attribute vec3 aV0;
attribute vec4 aT;     // рождение, жизнь, размер (px), сопротивление воздуха
attribute vec4 aCol;   // цвет × яркость, тяжесть
uniform float uTime;
uniform vec2 uViewport;
varying vec3 vColor;
varying vec2 vQ;

vec3 posAt(float age) {
  float k = max(aT.w, 0.05);
  float e = (1.0 - exp(-k * age)) / k;
  vec3 p = aP0 + aV0 * e;
  p.y -= aCol.a * (age - e) / k;
  p.y = max(p.y, 0.02);
  return p;
}

void main() {
  float age = uTime - aT.x;
  if (age < 0.0 || age > aT.y || aT.y <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float life = age / aT.y;
  vec4 ca = projectionMatrix * viewMatrix * vec4(posAt(age), 1.0);
  vec4 cb = projectionMatrix * viewMatrix * vec4(posAt(max(age - 0.045, 0.0)), 1.0);
  if (ca.w < 0.05 || cb.w < 0.05) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 sa = ca.xy / ca.w * uViewport;
  vec2 sb = cb.xy / cb.w * uViewport;
  vec2 dir = sa - sb;
  float dl = length(dir);
  dir = dl > 0.001 ? dir / dl : vec2(0.0, 1.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float w = aT.z * (1.0 - life * 0.6);
  // position.x — вдоль следа (0 хвост … 1 голова), position.y — поперёк (−1 … 1)
  vec2 s = mix(sb, sa, position.x) + nrm * position.y * w + dir * (position.x * 2.0 - 1.0) * w;
  vec4 c = mix(cb, ca, position.x);
  gl_Position = vec4(s / uViewport * c.w, c.z, c.w);
  float flick = 0.7 + 0.3 * sin(uTime * 60.0 + aT.x * 91.0);
  vColor = aCol.rgb * (1.0 - life) * (1.0 - life) * flick * (0.35 + 0.65 * smoothstep(0.0, 0.06, age));
  vQ = vec2(position.x, position.y);
}`;

const SPARK_FRAG = /* glsl */ `
varying vec3 vColor;
varying vec2 vQ;
void main() {
  float a = (1.0 - abs(vQ.y)) * (0.25 + 0.75 * vQ.x * vQ.x);
  gl_FragColor = vec4(vColor * a, 1.0);
}`;

export interface SparkOpts {
  /** основное направление (не обязательно единичное) и разброс: 0 — струя, 1 — во все стороны */
  dir?: THREE.Vector3; spread?: number;
  speed?: [number, number]; life?: [number, number];
  color?: THREE.Color; color2?: THREE.Color; bright?: number;
  size?: number; gravity?: number; drag?: number;
  /** разброс точки рождения */
  jitter?: number;
}

interface Fountain { pos: THREE.Vector3; until: number; rate: number; carry: number; opts: SparkOpts }
interface Delayed { at: number; fn: () => void }

const _d = new THREE.Vector3(), _u = new THREE.Vector3(), _w = new THREE.Vector3(), _col = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

export class Sparks {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private p0: THREE.InstancedBufferAttribute; private v0: THREE.InstancedBufferAttribute;
  private tt: THREE.InstancedBufferAttribute; private col: THREE.InstancedBufferAttribute;
  private cursor = 0;
  private dirty = false;
  private fountains: Fountain[] = [];
  private delayed: Delayed[] = [];
  private now = 0;
  /** доля искр, которую реально рождаем (качество) */
  budget = 1;
  private rand = Math.random;

  constructor(readonly capacity: number, time: { value: number }) {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const mk = (n: number) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * n), n); a.setUsage(THREE.DynamicDrawUsage); return a; };
    this.p0 = mk(3); this.v0 = mk(3); this.tt = mk(4); this.col = mk(4);
    geo.setAttribute('aP0', this.p0); geo.setAttribute('aV0', this.v0); geo.setAttribute('aT', this.tt); geo.setAttribute('aCol', this.col);
    geo.instanceCount = capacity;
    const mat = new THREE.ShaderMaterial({
      vertexShader: SPARK_VERT, fragmentShader: SPARK_FRAG,
      uniforms: { uTime: time, uViewport: { value: new THREE.Vector2(960, 540) } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 45;
  }

  setViewport(w: number, h: number) { (this.mesh.material.uniforms.uViewport.value as THREE.Vector2).set(w / 2, h / 2); }

  private spawn(pos: THREE.Vector3, o: SparkOpts) {
    const r = this.rand;
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.capacity;
    const spread = o.spread ?? 1;
    // случайное направление в конусе вокруг dir
    _d.copy(o.dir ?? UP).normalize();
    _u.set(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
    if (_u.lengthSq() < 1e-4) _u.set(0, 1, 0);
    _u.normalize();
    _w.copy(_d).lerp(_u, spread).normalize();
    const sp = o.speed ?? [2, 5];
    const speed = sp[0] + (sp[1] - sp[0]) * r();
    const lf = o.life ?? [0.5, 1.1];
    const j = o.jitter ?? 0;
    this.p0.setXYZ(i, pos.x + (r() - 0.5) * j, pos.y + (r() - 0.5) * j, pos.z + (r() - 0.5) * j);
    this.v0.setXYZ(i, _w.x * speed, _w.y * speed, _w.z * speed);
    this.tt.setXYZW(i, this.now, lf[0] + (lf[1] - lf[0]) * r(), (o.size ?? 2.2) * (0.6 + r() * 0.8), o.drag ?? 1.2);
    const br = (o.bright ?? 6) * (0.5 + r());
    _col.copy(o.color ?? WHITE);
    if (o.color2) _col.lerp(o.color2, r());
    this.col.setXYZW(i, _col.r * br, _col.g * br, _col.b * br, o.gravity ?? 6);
    this.dirty = true;
  }

  burst(pos: THREE.Vector3, count: number, opts: SparkOpts) {
    const n = Math.max(1, Math.round(count * this.budget));
    for (let i = 0; i < n; i++) this.spawn(pos, opts);
  }

  /** Фонтан: льётся duration секунд. */
  fountain(pos: THREE.Vector3, duration: number, rate: number, opts: SparkOpts) {
    this.fountains.push({ pos: pos.clone(), until: this.now + duration, rate, carry: 0, opts });
  }

  later(delay: number, fn: () => void) { this.delayed.push({ at: this.now + delay, fn }); }

  update(dt: number, now: number) {
    this.now = now;
    if (this.delayed.length) {
      const due = this.delayed.filter((d) => d.at <= now);
      if (due.length) { this.delayed = this.delayed.filter((d) => d.at > now); due.forEach((d) => d.fn()); }
    }
    if (this.fountains.length) {
      for (const f of this.fountains) {
        // фонтан разгорается и гаснет плавно
        f.carry += f.rate * this.budget * dt;
        const n = Math.floor(f.carry);
        f.carry -= n;
        for (let i = 0; i < n; i++) this.spawn(f.pos, f.opts);
      }
      this.fountains = this.fountains.filter((f) => f.until > now);
    }
    if (this.dirty) {
      this.p0.needsUpdate = this.v0.needsUpdate = this.tt.needsUpdate = this.col.needsUpdate = true;
      this.dirty = false;
    }
  }

  clear() { this.fountains = []; this.delayed = []; }
  dispose() { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

const WHITE = new THREE.Color(1, 1, 1);

// ───────────────────────── конфетти ─────────────────────────

const CONF_VERT = /* glsl */ `
attribute vec3 aP0;
attribute vec3 aV0;
attribute vec4 aInfo;   // рождение, фаза, скорость вращения, размер
attribute vec3 aCol;
uniform float uTime;
varying vec3 vColor;
void main() {
  float age = uTime - aInfo.x;
  if (age < 0.0 || age > 11.0 || aInfo.w <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float k = 1.6;
  float e = (1.0 - exp(-k * age)) / k;
  vec3 c = aP0 + aV0 * e;
  c.y -= 1.25 * (age - e);
  float sway = min(age, 1.5);
  c.x += sin(age * 1.7 + aInfo.y * 20.0) * 0.35 * sway;
  c.z += cos(age * 1.3 + aInfo.y * 33.0) * 0.3 * sway;
  c.y = max(c.y, 0.03);
  float landed = step(c.y, 0.031);
  float a1 = (aInfo.y * 6.283 + age * aInfo.z) * (1.0 - landed);
  float a2 = aInfo.y * 14.0 + age * aInfo.z * 0.6 * (1.0 - landed);
  vec3 q = vec3(position.xy * aInfo.w, 0.0);
  q.xy *= vec2(1.0, 0.55);
  // поворот вокруг X, затем вокруг Y
  q = vec3(q.x, q.y * cos(a1), q.y * sin(a1));
  q = vec3(q.x * cos(a2) + q.z * sin(a2), q.y, -q.x * sin(a2) + q.z * cos(a2));
  vec3 n = vec3(cos(a1) * sin(a2), -sin(a1), cos(a1) * cos(a2));
  float shade = 0.45 + 0.75 * abs(dot(normalize(n), normalize(vec3(0.2, 0.8, 0.55))));
  float fade = 1.0 - smoothstep(9.0, 11.0, age);
  vColor = aCol * shade * fade;
  gl_Position = projectionMatrix * viewMatrix * vec4(c + q, 1.0);
}`;

const CONF_FRAG = /* glsl */ `
varying vec3 vColor;
void main() { gl_FragColor = vec4(vColor, 1.0); }`;

const CONFETTI_COLORS = ['#ffc93d', '#ffd6a0', '#79dcff', '#ffe4b9', '#fbf7ff', '#6895ff', '#ff9a1f'];

export class Confetti {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private p0: THREE.InstancedBufferAttribute; private v0: THREE.InstancedBufferAttribute;
  private info: THREE.InstancedBufferAttribute; private col: THREE.InstancedBufferAttribute;
  private cursor = 0;
  budget = 1;
  constructor(readonly capacity: number, time: { value: number }) {
    const plane = new THREE.PlaneGeometry(2, 2);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.attributes.position);
    const mk = (n: number) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * n), n); a.setUsage(THREE.DynamicDrawUsage); return a; };
    this.p0 = mk(3); this.v0 = mk(3); this.info = mk(4); this.col = mk(3);
    geo.setAttribute('aP0', this.p0); geo.setAttribute('aV0', this.v0); geo.setAttribute('aInfo', this.info); geo.setAttribute('aCol', this.col);
    geo.instanceCount = capacity;
    const mat = new THREE.ShaderMaterial({ vertexShader: CONF_VERT, fragmentShader: CONF_FRAG, uniforms: { uTime: time }, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }
  /** Выстрел конфетти из точки. */
  shoot(now: number, pos: THREE.Vector3, dir: THREE.Vector3, count: number, power = 9) {
    const n = Math.round(count * this.budget);
    const c = new THREE.Color();
    for (let k = 0; k < n; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.capacity;
      _u.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
      _w.copy(dir).normalize().lerp(_u, 0.42).normalize().multiplyScalar(power * (0.45 + Math.random() * 0.75));
      this.p0.setXYZ(i, pos.x, pos.y, pos.z);
      this.v0.setXYZ(i, _w.x, _w.y, _w.z);
      this.info.setXYZW(i, now + Math.random() * 0.25, Math.random(), 4 + Math.random() * 9, 0.045 + Math.random() * 0.04);
      c.set(CONFETTI_COLORS[(Math.random() * CONFETTI_COLORS.length) | 0]);
      const hot = Math.random() < 0.25 ? 2.2 : 1.1;
      this.col.setXYZ(i, c.r * hot, c.g * hot, c.b * hot);
    }
    this.p0.needsUpdate = this.v0.needsUpdate = this.info.needsUpdate = this.col.needsUpdate = true;
    this.mesh.visible = true;
  }
  clear() {
    (this.info.array as Float32Array).fill(0);
    this.info.needsUpdate = true;
    this.mesh.visible = false;
  }
  dispose() { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}
