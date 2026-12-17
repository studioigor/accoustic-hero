// Пол сцены: тёмный глянец. На качестве high отражение настоящее — сцена рисуется второй раз зеркальной камерой
// в текстуру половинного размера, а пол размывает её по шероховатости. На medium и low отражения нет:
// вместо него блики ламп считаются формулой. Пятна света от лучей и тени под предметами есть всегда.
import * as THREE from 'three';
import { BEAM_UNIFORMS_GLSL, MAX_BEAMS, type BeamShared } from './materials';

const VERT = /* glsl */ `
uniform mat4 uMirrorMatrix;
varying vec3 vWorld;
varying vec4 vMirror;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vMirror = uMirrorMatrix * wp;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const FRAG = /* glsl */ `
${BEAM_UNIFORMS_GLSL}
uniform sampler2D tMirror;
uniform sampler2D uDetail;
uniform sampler2D uOcc;
uniform sampler2D uNoise;
uniform vec2 uMirrorTexel;
uniform float uReflect;
uniform float uOccSide;
uniform vec3 uBase;
uniform vec3 uAmbient;
uniform vec3 uSky;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec4 uPoints[4];       // xyz — положение точечного света, w — радиус
uniform vec3 uPointColors[4];
varying vec3 vWorld;
varying vec4 vMirror;

void main() {
  vec3 P = vWorld;
  vec3 toCam = cameraPosition - P;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec3 det = texture2D(uDetail, P.xz * 0.2).rgb;
  float rough = det.r;
  float occ = texture2D(uOcc, P.xz / uOccSide + 0.5).r;
  vec3 albedo = uBase * (0.7 + 0.7 * rough) * (1.0 - det.g * 0.45);
  vec3 R = reflect(-V, vec3(0.0, 1.0, 0.0));

  vec3 diffuse = uAmbient;
  vec3 spec = vec3(0.0);
  for (int i = 0; i < ${MAX_BEAMS}; i++) {
    if (i >= uBeamCount) break;
    vec3 bc = uBeamColor[i];
    if (bc.r + bc.g + bc.b < 0.002) continue;
    vec3 toP = P - uBeamApex[i];
    float d = length(toP);
    vec3 L = toP / d;
    float cw = uBeamAxis[i].w;
    float cone = smoothstep(cw - (1.0 - cw) * 1.0, cw + (1.0 - cw) * 0.75, dot(L, uBeamAxis[i].xyz));
    diffuse += bc * (cone * max(-L.y, 0.0) / (1.0 + d * d * 0.03));
    #ifndef MIRROR
      // блик линзы в глянце
      float sp = pow(max(dot(R, -L), 0.0), mix(700.0, 90.0, rough));
      spec += bc * sp * 0.5 * max(dot(-L, uBeamAxis[i].xyz) * -1.0 + 0.6, 0.15);
    #endif
  }
  for (int i = 0; i < 4; i++) {
    vec3 d3 = uPoints[i].xyz - P;
    float d2 = dot(d3, d3);
    float att = 1.0 / (1.0 + d2 / (uPoints[i].w * uPoints[i].w));
    att *= att;
    diffuse += uPointColors[i] * att * max(d3.y, 0.0) * inversesqrt(d2 + 1e-4);
    #ifndef MIRROR
      spec += uPointColors[i] * pow(max(dot(R, normalize(d3)), 0.0), mix(260.0, 50.0, rough)) * 0.35;
    #endif
  }
  vec3 col = albedo * diffuse * occ;

  float fres = 0.045 + 0.955 * pow(1.0 - max(V.y, 0.0), 4.2);
  #ifdef MIRROR
    vec2 uv = vMirror.xy / vMirror.w;
    vec2 wob = (texture2D(uNoise, P.xz * 0.31).rg - 0.5) * (0.002 + rough * 0.006);
    uv += wob;
    float lod = .6 + rough * 2.2;
    vec2 st = uMirrorTexel * (1.5 + rough * 4.5);
    vec3 refl = textureLod(tMirror, uv, lod).rgb * 0.34;
    refl += textureLod(tMirror, uv + vec2(0.0, st.y * 1.6), lod + 0.6).rgb * 0.2;
    refl += textureLod(tMirror, uv - vec2(0.0, st.y * 1.6), lod + 0.6).rgb * 0.2;
    refl += textureLod(tMirror, uv + vec2(st.x, st.y * 3.6), lod + 1.2).rgb * 0.13;
    refl += textureLod(tMirror, uv + vec2(-st.x, -st.y * 3.6), lod + 1.2).rgb * 0.13;
    col += refl * fres * uReflect * mix(1.0, occ, 0.35) * (1.0 - det.g * 0.3);
  #else
    col += (spec * mix(1.0, occ, 0.6) + uSky * fres * 0.5) * uReflect * (1.0 - det.g * 0.3);
  #endif

  float fog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  col = mix(col, uFogColor, fog);
  gl_FragColor = vec4(col, 1.0);
}`;

export class Floor {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly uniforms: Record<string, THREE.IUniform>;
  private rt: THREE.WebGLRenderTarget | null = null;
  private cam = new THREE.PerspectiveCamera();
  private mirror = false;

  constructor(shared: BeamShared, detail: THREE.Texture, occlusion: THREE.Texture, noise: THREE.Texture, occSide: number) {
    this.uniforms = {
      ...shared,
      tMirror: { value: null }, uMirrorMatrix: { value: new THREE.Matrix4() }, uMirrorTexel: { value: new THREE.Vector2(1 / 960, 1 / 540) },
      uDetail: { value: detail }, uOcc: { value: occlusion }, uNoise: { value: noise },
      uReflect: { value: .79 }, uOccSide: { value: occSide },
      uBase: { value: new THREE.Color('#1c1b1c') }, uAmbient: { value: new THREE.Color('#303034') }, uSky: { value: new THREE.Color('#17203e') },
      uFogColor: { value: new THREE.Color('#0a0d1b') }, uFogDensity: { value: 0.021 },
      uPoints: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, -50, 0, 1)) },
      uPointColors: { value: Array.from({ length: 4 }, () => new THREE.Vector3()) },
    };
    const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms, defines: {} });
    const geo = new THREE.PlaneGeometry(90, 70).rotateX(-Math.PI / 2).translate(0, 0, -6);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.cam.matrixAutoUpdate = false;
    this.cam.matrixWorldAutoUpdate = false;
  }

  get mirrorOn() { return this.mirror; }

  /** Включить или выключить настоящее отражение; размер — в пикселях холста. */
  setMirror(on: boolean, width: number, height: number) {
    const w = Math.max(64, Math.round(width / 2)), h = Math.max(64, Math.round(height / 2));
    if (on) {
      if (!this.rt) {
        this.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
      } else if (this.rt.width !== w || this.rt.height !== h) this.rt.setSize(w, h);
      this.uniforms.tMirror.value = this.rt.texture;
      (this.uniforms.uMirrorTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    } else if (this.rt) {
      this.rt.dispose(); this.rt = null;
      this.uniforms.tMirror.value = null;
    }
    if (on !== this.mirror) {
      this.mirror = on;
      const d = this.mesh.material.defines as Record<string, unknown>;
      if (on) d.MIRROR = ''; else delete d.MIRROR;
      this.mesh.material.needsUpdate = true;
    }
  }

  /** Нарисовать отражение: камера отражается относительно пола (y = 0). hide — что в отражении не нужно (дым, пыль). */
  renderMirror(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, hide: THREE.Object3D[]) {
    if (!this.rt) return;
    const e = camera.matrixWorld.elements;
    const cam = this.cam;
    // зеркалим оси камеры по Y; правую ось переворачиваем, чтобы тройка осталась правой
    cam.matrixWorld.set(
      -e[0], e[4], e[8], e[12],
      e[1], -e[5], -e[9], -e[13],
      -e[2], e[6], e[10], e[14],
      0, 0, 0, 1,
    );
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    cam.projectionMatrix.copy(camera.projectionMatrix);
    cam.projectionMatrix.elements[8] *= -1;   // картинка отражённой камеры зеркальна по X — сдвиг объектива тоже
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    cam.layers.enableAll();
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    (this.uniforms.uMirrorMatrix.value as THREE.Matrix4).copy(bias).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);

    const was = hide.map((o) => o.visible);
    hide.forEach((o) => { o.visible = false; });
    this.mesh.visible = false;
    const prevTarget = renderer.getRenderTarget();
    const prevAuto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, cam);
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevAuto;
    this.mesh.visible = true;
    hide.forEach((o, i) => { o.visible = was[i]; });
  }

  dispose() {
    this.rt?.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
