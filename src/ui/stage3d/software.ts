// Программный WebGL не имеет выделенной видеокарты. Оставляем ту же геометрию,
// текстуры, источники и движение, но сводим микрофасетное освещение всех поверхностей
// к одному шейдеру, без генерации карт отражений и отдельных программ на каждый материал.
import * as THREE from 'three';

const vertexShader = /* glsl */ `
varying vec3 n;
varying vec3 world;
varying vec2 tex;
uniform vec2 repeatUv;
void main() {
  mat4 model = modelMatrix;
  #ifdef USE_INSTANCING
    model *= instanceMatrix;
  #endif
  vec4 p = model * vec4(position,1.);
  world = p.xyz;
  n = normalize(mat3(model)*normal);
  tex = uv*repeatUv;
  gl_Position = projectionMatrix*viewMatrix*p;
}`;

const fragmentShader = /* glsl */ `
uniform sampler2D albedo;
uniform sampler2D emission;
uniform bool mapped;
uniform bool luminous;
uniform vec3 base;
uniform vec3 glow;
uniform float intensity;
uniform float metal;
uniform float roughness;
uniform bool guitar;
varying vec3 n;
varying vec3 world;
varying vec2 tex;
void main() {
  vec3 N=normalize(n)*(gl_FrontFacing?1.:-1.);
  vec3 v=normalize(cameraPosition-world);
  vec3 r=reflect(-v,N);
  vec3 key=normalize(guitar ? vec3(.18,.28,.43)-world : vec3(.0,6.,3.)-world);
  vec3 light=vec3(1.,.79,.56)*max(0.,dot(N,key));
  light += vec3(.2,.36,.65)*max(0.,dot(N,vec3(-.9,.39,.07)));
  light += vec3(.35,.74,1.)*max(0.,dot(N,vec3(.87,.49,.16)));
  if(guitar)
    light+=vec3(1.,.52,.21)*max(0.,dot(N,vec3(.85,.35,-.3)));
  light=light*(guitar?.79:.6)+vec3(.105,.127,.184);
  vec3 tint=mapped ? texture2D(albedo,tex).rgb*base : base;
  vec3 color=tint*light*(1.-metal*.62);
  float gloss=pow(max(dot(key,r),0.),mix(110.,8.,roughness));
  vec3 spec=vec3(1.,.79,.54)*gloss;
  float strips = smoothstep(.73,.99,cos(r.x*22.3 + r.z*8.7));
  spec+=mix(vec3(.29,.51,1.),vec3(1.,.65,.26),r.x*.5+.5)*strips*(.1 + metal*1.2)*(1.-roughness);
  spec+=vec3(.4,.61,1.)*pow(max(dot(r,vec3(-.8,.16,.57)),0.),45.);
  color+=spec*mix(vec3(.38),tint,metal)*(1.-roughness);
  color+=glow*intensity*(luminous ? texture2D(emission,tex).rgb : vec3(1.));
  gl_FragColor=vec4(color,1.);
}`;

export function simplifyLighting(root: THREE.Object3D, guitar=false) {
  const cache=new Map<THREE.MeshStandardMaterial,THREE.ShaderMaterial>();
  root.traverse(obj=>{
    if(!(obj instanceof THREE.Mesh) || !obj.material?.isMeshStandardMaterial) return;
    const m=obj.material as THREE.MeshStandardMaterial;
    let replacement=cache.get(m);
    if(!replacement) {
      replacement=new THREE.ShaderMaterial({
        vertexShader,fragmentShader,side:m.side,
        uniforms:{
          mapped:{value:!!m.map}, luminous:{value:!!m.emissiveMap},
          albedo:{value:m.map}, emission:{value:m.emissiveMap},
          base:{value:m.color}, glow:{value:m.emissive}, intensity:{value:m.emissiveIntensity},
          repeatUv:{value:m.map?.repeat ?? new THREE.Vector2(1,1)},
          metal:{value:m.metalness}, roughness:{value:m.roughness},
          guitar:{value:guitar},
        },
      });
      cache.set(m,replacement);
    }
    obj.material=replacement;
  });
}
