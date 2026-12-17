// Дым: большие слои с бегущим шумом на разной глубине и «клубы» у пола. Дым сам не светится —
// он показывает свет: холодный общий, тёплое зарево за барабанами, индиго слева, синее справа и вспышки.
import * as THREE from 'three';
import { rng } from './textures';
import { SCENE_DEPTH_GLSL, type SceneDepth } from './materials';

export interface SmokeLight {
  uAmbient: { value: THREE.Color };
  uWarm: { value: THREE.Color };
  uIndigo: { value: THREE.Color };
  uBlue: { value: THREE.Color };
  uFlash: { value: THREE.Color };
  uTime: { value: number };
  uNoise: { value: THREE.Texture };
  /** x — где по X центр тёплого зарева (в режиме меню свет уезжает вправо) */
  uWarmPos: { value: THREE.Vector3 };
}

const LIGHT_GLSL = /* glsl */ `
uniform vec3 uAmbient;
uniform vec3 uWarm;
uniform vec3 uIndigo;
uniform vec3 uBlue;
uniform vec3 uFlash;
uniform vec3 uWarmPos;
vec3 smokeLight(vec3 p, float warmK) {
  vec2 q = p.xy;
  vec2 w = q - uWarmPos.xy;
  vec2 a = q - vec2(-4.8, 3.3);
  vec2 b = q - vec2(4.8, 3.3);
  vec3 l = uAmbient * (0.75 + 0.25 * smoothstep(9.0, 1.0, p.y));
  l += uWarm * warmK * (exp(-dot(w, w) / 5.5) * 1.15 + exp(-dot(w, w) / 26.0) * 0.4);
  l += uIndigo * exp(-dot(a, a) / 13.0);
  l += uBlue * exp(-dot(b, b) / 13.0);
  l += uFlash * (0.5 + 0.5 * smoothstep(0.0, 3.0, p.y));
  return l;
}`;

const LAYER_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const LAYER_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform float uTime;
uniform vec4 uParams;   // x — масштаб, y — скорость, z — плотность, w — сдвиг узора
uniform vec2 uLayer;    // x — доля тёплого зарева, y — насколько слой закрывает то, что позади
varying vec2 vUv;
varying vec3 vWorld;
${LIGHT_GLSL}
void main() {
  vec2 p = vWorld.xy * uParams.x + uParams.w;
  float t = uTime * uParams.y;
  float n1 = texture2D(uNoise, p * 0.045 + vec2(t * 0.6, t * 0.08)).r;
  float n2 = texture2D(uNoise, p * 0.1 + vec2(-t * 0.42, t * 0.2) + n1 * 0.18).g;
  float n3 = texture2D(uNoise, p * 0.26 + vec2(t * 0.8, -t * 0.3) + n2 * 0.1).b;
  float d = n1 * 0.55 + n2 * 0.31 + n3 * 0.14;
  d = smoothstep(0.36, 0.7, d);
  float h = vWorld.y;
  float prof = mix(1.0, 0.42, smoothstep(0.5, 6.0, h)) * smoothstep(0.0, 0.8, h);
  float edge = smoothstep(0.0, 0.16, vUv.x) * smoothstep(1.0, 0.84, vUv.x) * smoothstep(1.0, 0.7, vUv.y);
  float a = d * prof * edge * uParams.z;
  vec3 light = smokeLight(vWorld, uLayer.x);
  gl_FragColor = vec4(light * a, a * uLayer.y);
}`;

const PUFF_VERT = /* glsl */ `
attribute vec3 iBase;
attribute vec4 iInfo;   // размер, фаза, скорость, плотность
uniform float uTime;
varying vec2 vUv;
varying vec3 vWorld;
varying vec4 vInfo;
void main() {
  float t = uTime * iInfo.z;
  vec3 c = iBase;
  c.x += sin(t * 0.7 + iInfo.y * 6.0) * 1.1 + sin(t * 0.23 + iInfo.y * 17.0) * 0.8;
  c.y += sin(t * 0.9 + iInfo.y * 11.0) * 0.14;
  c.z += cos(t * 0.5 + iInfo.y * 9.0) * 0.5;
  float ang = iInfo.y * 6.283 + t * 0.35;
  vec2 q = vec2(position.x * cos(ang) - position.y * sin(ang), position.x * sin(ang) + position.y * cos(ang));
  vec4 mv = viewMatrix * vec4(c, 1.0);
  mv.xy += q * iInfo.x * vec2(1.5, 1.0);
  vUv = position.xy;
  vInfo = iInfo;
  vWorld = (inverse(viewMatrix) * mv).xyz;
  gl_Position = projectionMatrix * mv;
}`;

const PUFF_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform float uTime;
varying vec2 vUv;
varying vec3 vWorld;
varying vec4 vInfo;
${LIGHT_GLSL}
${SCENE_DEPTH_GLSL}
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float t = uTime * 0.02;
  float n = texture2D(uNoise, vUv * 0.16 + vInfo.y * 3.7 + vec2(t, -t * 0.6)).r;
  float n2 = texture2D(uNoise, vUv * 0.41 + vInfo.y * 9.1 - vec2(t * 1.4, t)).g;
  float a = pow(1.0 - r, 1.6) * smoothstep(0.25, 0.8, n * 0.65 + n2 * 0.35 + (1.0 - r) * 0.35);
  a *= vInfo.w * smoothstep(0.0, 0.7, vWorld.y);
  // клуб не режется о предметы ровной линией, а тает возле них
  a *= clamp((sceneDistance() - length(vWorld - cameraPosition)) / 0.9, 0.0, 1.0);
  vec3 light = smokeLight(vWorld, 0.55);
  gl_FragColor = vec4(light * a, a * 0.5);
}`;

interface LayerSpec { z: number; scale: number; speed: number; density: number; warm: number; occlude: number }

const LAYERS: LayerSpec[] = [
  { z: -9.5, scale: 1.3, speed: 0.016, density: 0.85, warm: 1.0, occlude: 0.5 },
  { z: -6.2, scale: 1.6, speed: 0.022, density: 0.6, warm: 1.0, occlude: 0.4 },
  { z: -4.55, scale: 2.0, speed: 0.028, density: 0.4, warm: 0.9, occlude: 0.3 },
  { z: -3.2, scale: 2.4, speed: 0.03, density: 0.2, warm: 0.6, occlude: 0.25 },
  { z: -0.7, scale: 2.8, speed: 0.034, density: 0.06, warm: 0.2, occlude: 0.2 },
  { z: 1.6, scale: 3.2, speed: 0.04, density: 0.05, warm: 0.15, occlude: 0.2 },
  { z: 3.8, scale: 3.6, speed: 0.046, density: 0.03, warm: 0.1, occlude: 0.2 },
];
/** какие слои остаются на каждом качестве (индексы LAYERS) */
const KEEP = { high: [0, 1, 2, 3, 4, 5, 6], medium: [0, 1, 3, 5], low: [1] };

export class Smoke {
  readonly group = new THREE.Group();
  private layers: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>[] = [];
  private puffs: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private geo: THREE.PlaneGeometry;
  private puffTotal: number;
  /** общая плотность (растёт с энергией и на взрывах) */
  density = 1;

  constructor(private light: SmokeLight, depth: SceneDepth) {
    this.geo = new THREE.PlaneGeometry(56, 17);
    LAYERS.forEach((L, i) => {
      const mat = new THREE.ShaderMaterial({
        vertexShader: LAYER_VERT, fragmentShader: LAYER_FRAG,
        uniforms: { ...light, uParams: { value: new THREE.Vector4(L.scale, L.speed, L.density, i * 13.7) }, uLayer: { value: new THREE.Vector2(L.warm, L.occlude) } },
        transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      });
      const mesh = new THREE.Mesh(this.geo, mat);
      mesh.position.set(0, 8.5, L.z);
      mesh.renderOrder = 10 + i;
      mesh.frustumCulled = false;
      mesh.userData.spec = L;
      this.layers.push(mesh);
      this.group.add(mesh);
    });

    // клубы у пола: по краям сцены, за подиумом и у усилителей
    const rand = rng(2024);
    const spots: [number, number, number, number][] = [];   // x, y, z, размер
    for (let i = 0; i < 44; i++) {
      const side = i % 2 ? 1 : -1;
      const zone = i % 4;
      if (zone === 0) spots.push([side * (3.8 + rand() * 3.6), 0.6 + rand() * 0.8, -2.5 + rand() * 4.5, 1.4 + rand() * 1.2]);
      else if (zone === 1) spots.push([(rand() - 0.5) * 7, 0.7 + rand() * 1.2, -4.8 - rand() * 1.6, 1.6 + rand() * 1.4]);
      else if (zone === 2) spots.push([side * (2.0 + rand() * 3), 0.5 + rand() * 0.6, -1.2 + rand() * 2.4, 1.0 + rand() * 1.0]);
      else spots.push([side * (5.2 + rand() * 3), 1.2 + rand() * 2.0, -5 + rand() * 6, 1.9 + rand() * 1.6]);
    }
    this.puffTotal = spots.length;
    const plane = new THREE.PlaneGeometry(2, 2);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.attributes.position);
    const base = new Float32Array(spots.length * 3), info = new Float32Array(spots.length * 4);
    spots.forEach(([x, y, z, s], i) => {
      base.set([x, y, z], i * 3);
      info.set([s, rand(), 0.25 + rand() * 0.5, 0.2 + rand() * 0.25], i * 4);
    });
    geo.setAttribute('iBase', new THREE.InstancedBufferAttribute(base, 3));
    geo.setAttribute('iInfo', new THREE.InstancedBufferAttribute(info, 4));
    geo.instanceCount = spots.length;
    const mat = new THREE.ShaderMaterial({
      vertexShader: PUFF_VERT, fragmentShader: PUFF_FRAG, uniforms: { ...light, ...depth },
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.puffs = new THREE.Mesh(geo, mat);
    this.puffs.frustumCulled = false;
    this.puffs.renderOrder = 18;
    this.group.add(this.puffs);
  }

  setQuality(q: 'high' | 'medium' | 'low') {
    const keep = KEEP[q];
    this.layers.forEach((m, i) => { m.visible = keep.includes(i); });
    this.puffs.visible = q !== 'low';
    this.puffs.geometry.instanceCount = q === 'high' ? this.puffTotal : Math.round(this.puffTotal * 0.45);
    this.boost = q === 'low' ? 1.9 : q === 'medium' ? 1.35 : 1;
  }
  private boost = 1;

  update() {
    for (const m of this.layers) {
      const L = m.userData.spec as LayerSpec;
      (m.material.uniforms.uParams.value as THREE.Vector4).z = L.density * this.density * this.boost;
    }
    void this.light;
  }

  dispose() {
    this.geo.dispose();
    this.layers.forEach((m) => m.material.dispose());
    this.puffs.geometry.dispose();
    this.puffs.material.dispose();
  }
}
