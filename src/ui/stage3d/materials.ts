// Материалы сцены и «свет от лучей»: каждый луч прожектора ещё и по-настоящему освещает предметы,
// по которым проходит (барабаны, усилители, фермы). Для этого в стандартный материал Three.js
// дописывается короткий цикл по лучам — без единого настоящего SpotLight на голову.
import * as THREE from 'three';
import { makeAmpHeadTextures, makeBassHeadTexture, makeCaseTexture, makeCymbalTexture, makeGrilleTexture, makeMeshGrilleTexture, makeRugTexture, makeSoundboardTexture, makeWearTexture, makeSpinMap, makeLensTexture } from './textures';

export const MAX_BEAMS = 12;

/** Общие данные о лучах: их читают материалы предметов, пол, пылинки. Обновляет световой риг каждый кадр. */
export interface BeamShared {
  /** мнимая вершина конуса луча (мир) */
  uBeamApex: { value: THREE.Vector3[] };
  /** xyz — ось луча, w — косинус половины угла раскрытия */
  uBeamAxis: { value: THREE.Vector4[] };
  /** цвет × яркость; ноль — луч выключен */
  uBeamColor: { value: THREE.Vector3[] };
  /** сколько лучей считать (качество low — 4) */
  uBeamCount: { value: number };
  /** общий множитель света лучей на предметах */
  uBeamLit: { value: number };
}

export function createBeamShared(): BeamShared {
  return {
    uBeamApex: { value: Array.from({ length: MAX_BEAMS }, () => new THREE.Vector3(0, 100, 0)) },
    uBeamAxis: { value: Array.from({ length: MAX_BEAMS }, () => new THREE.Vector4(0, -1, 0, 0.99)) },
    uBeamColor: { value: Array.from({ length: MAX_BEAMS }, () => new THREE.Vector3()) },
    uBeamCount: { value: MAX_BEAMS },
    uBeamLit: { value: 1 },
  };
}

/** Глубина уже нарисованной сцены: по ней лучи и дым обрезаются о предметы (барабаны и усилители — силуэтом на фоне луча). */
export interface SceneDepth {
  tDepth: { value: THREE.Texture | null };
  uInvRes: { value: THREE.Vector2 };
  uProjInv: { value: THREE.Matrix4 };
  /** 1 — глубина годится для текущего прохода, 0 — нет (отражение в полу рисуется другой камерой) */
  uDepthClip: { value: number };
}
export function createSceneDepth(): SceneDepth {
  return { tDepth: { value: null }, uInvRes: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() }, uDepthClip: { value: 0 } };
}
/** GLSL: расстояние от камеры до ближайшего предмета в этом пикселе (или очень большое число, если глубины нет). */
export const SCENE_DEPTH_GLSL = /* glsl */ `
uniform sampler2D tDepth;
uniform vec2 uInvRes;
uniform mat4 uProjInv;
uniform float uDepthClip;
float sceneDistance() {
  if (uDepthClip < 0.5) return 1e5;
  vec2 suv = gl_FragCoord.xy * uInvRes;
  float dz = texture2D(tDepth, suv).r;
  vec4 vp = uProjInv * vec4(suv * 2.0 - 1.0, dz * 2.0 - 1.0, 1.0);
  return length(vp.xyz / vp.w);
}
`;

export const BEAM_UNIFORMS_GLSL = /* glsl */ `
uniform vec3 uBeamApex[${MAX_BEAMS}];
uniform vec4 uBeamAxis[${MAX_BEAMS}];
uniform vec3 uBeamColor[${MAX_BEAMS}];
uniform int uBeamCount;
uniform float uBeamLit;
`;

const BEAM_LIGHT_FRAGMENT = /* glsl */ `
{
  for (int i = 0; i < ${MAX_BEAMS}; i++) {
    if (i >= uBeamCount) break;
    vec3 bc = uBeamColor[i];
    if (bc.r + bc.g + bc.b < 0.002) continue;
    vec3 toP = vSt3World - uBeamApex[i];
    float d = length(toP);
    vec3 Lw = toP / max(d, 1e-4);
    float cw = uBeamAxis[i].w;
    // мягкая полутень: от 1,4 угла раскрытия до половины
    float cone = smoothstep(cw - (1.0 - cw) * 1.0, cw + (1.0 - cw) * 0.75, dot(Lw, uBeamAxis[i].xyz));
    if (cone <= 0.0) continue;
    IncidentLight bl;
    bl.color = bc * (cone * uBeamLit / (1.0 + d * d * 0.03));
    bl.direction = normalize(mat3(viewMatrix) * (-Lw));
    bl.visible = true;
    RE_Direct(bl, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  }
}
`;

/** Дописать материалу свет от лучей. Работает с MeshStandardMaterial и MeshPhysicalMaterial. */
export function beamLit<T extends THREE.MeshStandardMaterial>(material: T, shared: BeamShared): T {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSt3World;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        {
          vec4 st3wp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            st3wp = instanceMatrix * st3wp;
          #endif
          vSt3World = (modelMatrix * st3wp).xyz;
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSt3World;\n${BEAM_UNIFORMS_GLSL}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${BEAM_LIGHT_FRAGMENT}`);
  };
  material.customProgramCacheKey = () => 'st3-beamlit';
  return material;
}

export interface StageMaterials {
  truss: THREE.MeshStandardMaterial;
  blackMetal: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  tolex: THREE.MeshStandardMaterial;
  grille: THREE.MeshStandardMaterial;
  meshGrille: THREE.MeshStandardMaterial;
  ampFace: THREE.MeshStandardMaterial;
  deck: THREE.MeshStandardMaterial;
  skirt: THREE.MeshStandardMaterial;
  casePanel: THREE.MeshStandardMaterial;
  shell: THREE.MeshPhysicalMaterial;
  drumHead: THREE.MeshStandardMaterial;
  bassHead: THREE.MeshStandardMaterial;
  cymbal: THREE.MeshStandardMaterial;
  rug: THREE.MeshStandardMaterial;
  rubber: THREE.MeshStandardMaterial;
  wood: THREE.MeshStandardMaterial;
  woodDark: THREE.MeshStandardMaterial;
  soundboard: THREE.MeshStandardMaterial;
  lens: THREE.MeshBasicMaterial;
  all: THREE.Material[];
  textures: THREE.Texture[];
}

export function createMaterials(shared: BeamShared): StageMaterials {
  const textures: THREE.Texture[] = [];
  const keep = <T extends THREE.Texture>(t: T) => { textures.push(t); return t; };
  const all: THREE.Material[] = [];
  const std = (p: THREE.MeshStandardMaterialParameters) => { const m = beamLit(new THREE.MeshStandardMaterial(p), shared); all.push(m); return m; };

  const grilleMap = keep(makeGrilleTexture());
  const spruce = keep(makeSoundboardTexture());
  const wear = keep(makeWearTexture());
  const finish = { roughnessMap: wear, bumpMap: wear, bumpScale: .0014 };
  const meshMap = keep(makeMeshGrilleTexture());
  meshMap.repeat.set(10, 6);
  const amp = makeAmpHeadTextures();
  keep(amp.map); keep(amp.emissive);
  const caseMap = keep(makeCaseTexture());
  const cymbalMap = keep(makeCymbalTexture());
  const bassMap = keep(makeBassHeadTexture());
  const rugMap = keep(makeRugTexture());

  const shell = beamLit(new THREE.MeshPhysicalMaterial({ color: '#61351c', metalness: .52, roughness: .34, roughnessMap: wear, clearcoat: .85, clearcoatRoughness: .17 }), shared);
  const lens = new THREE.MeshBasicMaterial({ fog: false, map: keep(makeLensTexture()) });
  const cymbal = beamLit(new THREE.MeshPhysicalMaterial({
    map: cymbalMap, color: '#fffbe8', metalness: .95, roughness: .22,
    roughnessMap: wear, bumpMap: cymbalMap, bumpScale: .00095,
    anisotropyMap: keep(makeSpinMap()), anisotropy: .77, side: THREE.DoubleSide,
  }), shared);
  all.push(shell,lens,cymbal);

  return {
    truss: std({ color: '#686e77', metalness: .91, roughness: .43, roughnessMap: wear }),
    blackMetal: std({ color: '#28272a', metalness: .7, roughness: .46, ...finish }),
    chrome: std({ color: '#fcfaf3', metalness: 1, roughness: .22, roughnessMap: wear }),
    tolex: std({ color: '#1b1b1d', metalness: .12, roughness: .62, ...finish }),
    grille: std({ map: grilleMap, color: '#ffffff', metalness: 0, roughness: 0.9, emissiveMap: grilleMap, emissive: '#ffffff', emissiveIntensity: 0.07 }),
    meshGrille: std({ map: meshMap, color: '#ffffff', metalness: 0.6, roughness: 0.5 }),
    ampFace: std({ map: amp.map, emissiveMap: amp.emissive, emissive: '#ffffff', emissiveIntensity: 2.4, metalness: 0.2, roughness: 0.55 }),
    deck: std({ color: '#151516', metalness: 0.0, roughness: 0.85 }),
    skirt: std({ color: '#192544', metalness: 0, roughness: .91 }),
    casePanel: std({ map: caseMap, color: '#ffffff', metalness: .32, roughness: .54, ...finish }),
    shell,
    drumHead: std({ color: '#f3ead8', metalness: 0, roughness: 0.55 }),
    bassHead: std({ map: bassMap, color: '#ffffff', metalness: 0, roughness: 0.5, emissiveMap: bassMap, emissive: '#ffffff', emissiveIntensity: 0.22 }),
    cymbal, lens,
    rug: std({ map: rugMap, color: '#948281', metalness: 0, roughness: 1 }),
    rubber: std({ color: '#0b0a0f', metalness: 0, roughness: 0.7 }),
    wood: std({ color: '#c58a4a', metalness: 0, roughness: 0.38 }),
    soundboard: std({ map: spruce, roughness: 0.32, emissiveMap: spruce, emissive: '#ffdfbc', emissiveIntensity: 0.24 }),
    woodDark: std({ color: '#3a2114', metalness: 0, roughness: 0.45 }),
    all,
    textures,
  };
}
