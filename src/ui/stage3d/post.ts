// Постобработка: свечение (bloom) своей сборки и финальный проход — экспозиция, плёночная кривая,
// виньетка, зерно, вспышка и «провал» на промахе. Свой bloom вместо UnrealBloomPass: сцена рисуется в одну
// цель со сглаживанием, дальше только маленькие текстуры — дешевле и можно менять размер по качеству.
import * as THREE from 'three';

const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Уменьшение вдвое, 13 выборок (Jimenez, 2014): не мерцает на тонких ярких деталях вроде ламп и труб ферм.
const DOWN_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold;
varying vec2 vUv;
vec3 tap(vec2 o) { return min(texture2D(tSrc, vUv + o * uTexel).rgb, vec3(24.0)); }
void main() {
  vec3 e = tap(vec2(0.0));
  vec3 a = tap(vec2(-2.0, 2.0)), b = tap(vec2(0.0, 2.0)), c = tap(vec2(2.0, 2.0));
  vec3 d = tap(vec2(-2.0, 0.0)), f = tap(vec2(2.0, 0.0));
  vec3 g = tap(vec2(-2.0, -2.0)), h = tap(vec2(0.0, -2.0)), i = tap(vec2(2.0, -2.0));
  vec3 j = tap(vec2(-1.0, 1.0)), k = tap(vec2(1.0, 1.0)), l = tap(vec2(-1.0, -1.0)), m = tap(vec2(1.0, -1.0));
  vec3 col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  #ifdef PREFILTER
    float br = max(col.r, max(col.g, col.b));
    float knee = uThreshold * 0.6;
    float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
    soft = soft * soft / (4.0 * knee + 1e-4);
    col *= max(soft, br - uThreshold) / max(br, 1e-4);
  #endif
  gl_FragColor = vec4(col, 1.0);
}`;

const UP_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uWeight;
varying vec2 vUv;
void main() {
  vec4 o = uTexel.xyxy * vec4(1.0, 1.0, -1.0, 0.0);
  vec3 col = texture2D(tSrc, vUv).rgb * 4.0;
  col += (texture2D(tSrc, vUv - o.xw).rgb + texture2D(tSrc, vUv + o.xw).rgb + texture2D(tSrc, vUv - o.wy).rgb + texture2D(tSrc, vUv + o.wy).rgb) * 2.0;
  col += texture2D(tSrc, vUv - o.xy).rgb + texture2D(tSrc, vUv - o.zy).rgb + texture2D(tSrc, vUv + o.zy).rgb + texture2D(tSrc, vUv + o.xy).rgb;
  gl_FragColor = vec4(col * (uWeight / 16.0), 1.0);
}`;

const FINAL_FRAG = /* glsl */ `
uniform sampler2D tScene;
uniform sampler2D tGuitar;
uniform sampler2D tSoft;
uniform float uPortrait;
uniform vec2 uPixel;
uniform sampler2D tBloom;
uniform float uBloom;
uniform float uExposure;
uniform float uVignette;
uniform float uTime;
uniform vec3 uFlash;
uniform float uDip;
uniform vec3 uDipTint;
uniform float uLaneGuard;
uniform float uSaturation;
uniform float uGrain;
uniform vec2 uAberration;
varying vec2 vUv;

vec3 aces(vec3 x) {
  // плёночная кривая (приближение ACES, Narkowicz)
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  vec2 q = vUv - 0.5;
  #ifdef ABERRATION
    vec2 ab = q * dot(q, q) * uAberration;
    vec3 col = vec3(texture2D(tScene, vUv + ab).r, texture2D(tScene, vUv).g, texture2D(tScene, vUv - ab).b);
  #else
    vec3 col = texture2D(tScene, vUv).rgb;
  #endif
  #ifdef BLOOM
    col += texture2D(tBloom, vUv).rgb * uBloom;
  #endif
  // На заставке фокус ближе зрителя. Фон остаётся живой сценой,
  // огоньки прожекторов расплываются в диски рассеяния.
  if (uPortrait > .001) {
    vec3 blur = vec3(0.);
    float weight = .0;
    for (int i=0; i<8; i++) {
      float a = float(i)*2.399963;
      vec2 offset = vec2(cos(a),sin(a))*sqrt(float(i)+.5)*uPixel*2.45*uPortrait;
      vec3 sampleColor = min(texture2D(tSoft,vUv+offset).rgb,vec3(3.5));
      float w = 1. + dot(sampleColor, vec3(.16,.32,.05));
      blur += sampleColor*w;
      weight += w;
    }
    vec3 defocus = blur/weight*.52;
    #ifdef BLOOM
      defocus += texture2D(tBloom,vUv).rgb*.072;
    #endif
    defocus *= vec3(.4,.72,1.32);
    defocus += vec3(.042,.114,.304)*exp(-distance(vUv,vec2(.52,.67))*5.);
    defocus += vec3(1.,.49,.14)*exp(-distance(vUv,vec2(.89,.82))*7.);
    vec4 guitar = texture2D(tGuitar,vUv);
    vec3 frame = guitar.rgb + defocus*(1.-guitar.a);
    col = mix(col,frame,uPortrait);
  }
  // всё яркое — выше ленты нот: вспышка гаснет к нижней части кадра
  float upper = mix(1.0, smoothstep(0.3, 0.62, vUv.y), uLaneGuard);
  col += uFlash * upper * (0.35 + 0.65 * col);
  col *= uExposure * (1.0 - uDip * 0.42) * mix(1.0, 0.78 + 0.22 * smoothstep(0.2, 0.5, vUv.y), uLaneGuard);
  float vig = 1.0 - dot(q * vec2(1.05, 1.25), q * vec2(1.05, 1.25)) * uVignette;
  col *= clamp(vig, 0.0, 1.0);
  // Мягкие блики ламп, небольшое рассеяние между цветовыми каналами объектива.
  vec3 halo = max(col,vec3(0.0));
  float peak = max(max(halo.r,halo.g),halo.b);
  float crossTalk = .022 + .055 * smoothstep(.9,5.,peak);
  col = aces(mix(halo,vec3(peak),crossTalk));
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, uSaturation);
  // Тени уходят в холодный уголь, пересвеченные участки — в тёплый белый.
  col *= mix(vec3(.83,.96,1.12),vec3(1.02,.995,.96),smoothstep(.01,.46,luma));
  col = max((col - .006)*1.014, vec3(.00028));
  // промах: кадр на миг холодеет (или краснеет на неверной ноте)
  col = mix(col, luma * uDipTint * 1.6, uDip * 0.55);
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
  col += (hash(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) * uGrain;
  gl_FragColor = vec4(col, 1.0);
}`;

export type PostQuality = 'high' | 'medium' | 'low';

export class Post {
  readonly uniforms: Record<string, THREE.IUniform>;
  private sceneRT!: THREE.WebGLRenderTarget;
  private soft?: THREE.WebGLRenderTarget;
  private mips: THREE.WebGLRenderTarget[] = [];
  private quad: THREE.Mesh;
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private fsScene = new THREE.Scene();
  private down: THREE.ShaderMaterial;
  private prefilter: THREE.ShaderMaterial;
  private up: THREE.ShaderMaterial;
  private final: THREE.ShaderMaterial;
  private w = 2; private h = 2;
  private depthTex: THREE.DepthTexture | null = null;
  private q: PostQuality = 'high';

  constructor(private renderer: THREE.WebGLRenderer) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    const mk = (frag: string, uniforms: Record<string, THREE.IUniform>, extra: THREE.ShaderMaterialParameters = {}) =>
      new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, ...extra });
    this.down = mk(DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1 } });
    this.prefilter = mk(DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 0.95 } }, { defines: { PREFILTER: '' } });
    this.up = mk(UP_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uWeight: { value: 1 } }, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true });
    this.uniforms = {
      tScene: { value: null }, tGuitar: { value: null }, tSoft: {value:null}, uPortrait: { value: 0 }, uPixel: {value:new THREE.Vector2()}, tBloom: { value: null }, uBloom: { value: .077 }, uExposure: { value: 0.92 }, uVignette: { value: 0.9 },
      uTime: { value: 0 }, uFlash: { value: new THREE.Color(0, 0, 0) }, uDip: { value: 0 }, uDipTint: { value: new THREE.Color(0.6, 0.75, 1.0) },
      uLaneGuard: { value: 0 }, uSaturation: { value: .975 }, uGrain: { value: .024 }, uAberration: { value: new THREE.Vector2(.0018,.0018) },
    };
    this.final = mk(FINAL_FRAG, this.uniforms, { defines: { BLOOM: '', ABERRATION: '' } });
    this.quad = new THREE.Mesh(geo, this.down);
    this.quad.frustumCulled = false;
    this.fsScene.add(this.quad);
  }

  /** Размер холста в пикселях и качество. Пересоздаёт цели отрисовки. dense — холст плотнее экранных пикселей (Retina). */
  configure(width: number, height: number, q: PostQuality, dense = false) {
    this.w = Math.max(2, width); this.h = Math.max(2, height); this.q = q;
    this.uniforms.uPixel.value.set(1/this.w,1/this.h);
    this.sceneRT?.dispose();
    this.mips.forEach((m) => m.dispose());
    this.mips = [];
    // Сглаживание ×4 — самое дорогое в кадре (замер: 13,1 мс против 9,7 мс на холсте 2880×1620). На плотном холсте
    // картинка и так рисуется с запасом по пикселям, там хватает ×2
    const samples = q === 'high' ? (dense ? 2 : 4) : q === 'medium' ? 2 : 0;
    this.sceneRT = new THREE.WebGLRenderTarget(this.w, this.h, { type: THREE.HalfFloatType, samples, depthBuffer: true });
    // Глубина сцены нужна лучам и дыму. Читать её можно только у цели со сглаживанием: там рисуем в один буфер,
    // а читаем из другого («сведённого»). Без сглаживания (low) это был бы один и тот же буфер — так нельзя.
    this.depthTex?.dispose();
    this.depthTex = null;
    if (samples > 0) {
      this.depthTex = new THREE.DepthTexture(this.w, this.h);
      this.depthTex.minFilter = this.depthTex.magFilter = THREE.NearestFilter;
      this.sceneRT.depthTexture = this.depthTex;
    }
    if (q !== 'low') {
      // high — bloom от половины кадра, medium — от четверти
      let div = q === 'high' ? 2 : 4;
      const levels = q === 'high' ? 6 : 5;
      for (let i = 0; i < levels; i++) {
        const w = Math.max(2, Math.round(this.w / div)), h = Math.max(2, Math.round(this.h / div));
        this.mips.push(new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false }));
        div *= 2;
      }
    }
    const d = this.final.defines as Record<string, unknown>;
    const wantBloom = q !== 'low', wantAb = q === 'high';
    if (('BLOOM' in d) !== wantBloom || ('ABERRATION' in d) !== wantAb) {
      if (wantBloom) d.BLOOM = ''; else delete d.BLOOM;
      if (wantAb) d.ABERRATION = ''; else delete d.ABERRATION;
      this.final.needsUpdate = true;
    }
  }

  get target() { return this.sceneRT; }
  /** глубина сцены после первого прохода (нет на качестве low) */
  get depth(): THREE.DepthTexture | null { return this.depthTex; }

  private pass(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.fsScene, this.cam);
  }

  /** Сцена уже нарисована в target; здесь — свечение и вывод на экран. */
  render(time: number) {
    const r = this.renderer;
    const prevAuto = r.autoClear;
    r.autoClear = false;
    if (this.q !== 'low' && this.mips.length) {
      // вниз: первая ступень отбирает яркое
      let src: THREE.WebGLRenderTarget = this.sceneRT;
      this.mips.forEach((m, i) => {
        const mat = i === 0 ? this.prefilter : this.down;
        mat.uniforms.tSrc.value = src.texture;
        // medium прыгает сразу в четверть кадра — шаг выборки шире
        const k = i === 0 && this.q === 'medium' ? 2 : 1;
        (mat.uniforms.uTexel.value as THREE.Vector2).set(k / src.width, k / src.height);
        this.pass(mat, m);
        src = m;
      });
      // вверх: каждый уровень добавляет размытое с уровня ниже
      for (let i = this.mips.length - 1; i > 0; i--) {
        const from = this.mips[i], to = this.mips[i - 1];
        this.up.uniforms.tSrc.value = from.texture;
        (this.up.uniforms.uTexel.value as THREE.Vector2).set(1 / from.width, 1 / from.height);
        this.up.uniforms.uWeight.value = 1.0;
        this.pass(this.up, to);
      }
      this.uniforms.tBloom.value = this.mips[0].texture;
    }
    if (this.uniforms.uPortrait.value>0) {
      this.soft ??= new THREE.WebGLRenderTarget(2,2,{type:THREE.HalfFloatType,depthBuffer:false});
      this.soft.setSize(Math.ceil(this.w/4), Math.ceil(this.h/4));
      this.down.uniforms.tSrc.value = this.sceneRT.texture;
      (this.down.uniforms.uTexel.value as THREE.Vector2).set(1.4/this.w,1.4/this.h);
      this.pass(this.down,this.soft);
      this.uniforms.tSoft.value=this.soft.texture;
    } else if(this.soft) {
      this.soft.dispose();
      this.soft=undefined;
      this.uniforms.tSoft.value=null;
    }
    this.uniforms.tScene.value = this.sceneRT.texture;
    this.uniforms.uTime.value = time;
    this.pass(this.final, null);
    r.autoClear = prevAuto;
  }

  dispose() {
    this.sceneRT?.dispose();
    this.soft?.dispose();
    this.depthTex?.dispose();
    this.mips.forEach((m) => m.dispose());
    this.quad.geometry.dispose();
    for (const m of [this.down, this.prefilter, this.up, this.final]) m.dispose();
  }
}
