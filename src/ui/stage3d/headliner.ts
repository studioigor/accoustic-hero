// Центральная вывеска, экран и световые колонны. У вывески отдельные слои
// металла, светящегося акрила и ламп. Статика собрана по одному мешу на материал.
import * as THREE from 'three';
import { Batcher, LAYOUT, xf } from './set';
import type { StageMaterials } from './materials';
import type { LightShow } from './show';
import type { Glows } from './rig';

const WALL_VERT = /* glsl */ `
varying vec3 vWorld;
void main(){
  vec4 p = modelMatrix * vec4(position, 1.);
  vWorld = p.xyz;
  gl_Position = projectionMatrix * viewMatrix * p;
}`;

const WALL_FRAG = /* glsl */ `
uniform float uBeat;
uniform float uPulse;
uniform float uDrive;
uniform float uPower;
uniform sampler2D tSmoke;
varying vec3 vWorld;
void main(){
  vec2 p = vWorld.xy - vec2(0., 1.35);
  vec2 grid = vWorld.xy * 21.;
  // Отдельные светодиоды вблизи. Плавно гасим сетку вдалеке,
  // чтобы при объезде камеры не проявлялись полосы муара.
  float pitch = max(fwidth(grid.x), fwidth(grid.y));
  float dots = 1. - smoothstep(.24,.48, length(fract(grid) - .5));
  float led = mix(.36 + .92*dots, .76, smoothstep(.24,.78,pitch));

  float r = length(p);
  float a = atan(p.y, abs(p.x)+.0001);
  vec2 drift = vec2(abs(p.x) * .12, p.y * .18 - uBeat * .038);
  float smoke = texture2D(tSmoke, drift).g + texture2D(tSmoke, drift*1.95).r * .24;
  float rays = .5 + .5*cos(a*23. + sin(uBeat*.31) + smoke);
  float ripple = .5 + .5*cos(3.*r - 1.57*uBeat + 1.5*smoke);
  float haze = smoothstep(.23,.97,smoke) * (.11 + .29*rays + .21*ripple);
  haze *= (.83 + .4*uPulse) * exp(-r*.32);
  vec3 col = mix(vec3(.014,.022,.07), vec3(.031,.15,.48), haze*1.84);
  col += vec3(1.52,.536,.093) * haze * (1. - smoothstep(1.3,3.8,r));
  // Медленно всплывающие золотые огни с собственным ритмом мерцания.
  vec2 cells = p * vec2(2.6,2.2) - vec2(.033,.11)*uBeat;
  vec2 id = floor(cells);
  vec2 seed = fract(sin(vec2(dot(id,vec2(5.17,28.31)),dot(id,vec2(21.78,9.86))))*456.72);
  float br = smoothstep(.25,.95,seed.x)*(.72+.28*cos(uBeat+seed.y*6.28));
  vec2 delta = fract(cells) - mix(vec2(.21),vec2(.79),seed);
  float d2 = dot(delta,delta);
  float lantern = exp(-d2*178.) + .17*exp(-d2*27.);
  col += vec3(2.8,1.64,.48)*br*lantern*(.7 + uPulse*.6 + uDrive*.72);
  col *= .15 + .85*smoothstep(0.,1.,vWorld.y);
  gl_FragColor = vec4(col * led * uPower, 1.);
}`;

type Point = [number, number];

function plate(shape: THREE.Shape, depth: number, bevel: number) {
  return new THREE.ExtrudeGeometry(shape, {
    depth, curveSegments: 12, bevelEnabled: true,
    bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2,
  });
}

function polygon(pts: Point[]) {
  const path = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  path.closePath();
  return path;
}

export class Headliner {
  readonly group = new THREE.Group();
  private trim = new THREE.MeshStandardMaterial({ color: '#593612', metalness: .63, roughness: .28 });
  private amber = new THREE.MeshStandardMaterial({ color: '#f6c279', metalness: .78, roughness: .36 });
  private bolt = new THREE.MeshBasicMaterial({ fog: false });
  private lamps: THREE.InstancedMesh;
  private banks: THREE.Vector3[] = [];
  private color = new THREE.Color();
  private wall: THREE.ShaderMaterial;

  constructor(m: StageMaterials, noise: THREE.Texture) {
    this.wall = new THREE.ShaderMaterial({
      uniforms: {
        uBeat: { value: 0 }, uPulse: { value: 0 }, uDrive: { value: 0 },
        uPower: { value: 1 }, tSmoke: { value: noise },
      },
      vertexShader: WALL_VERT, fragmentShader: WALL_FRAG,
    });
    const b = new Batcher();
    this.trim.roughnessMap = this.amber.roughnessMap = m.truss.roughnessMap;
    const panels = [0, -1, 1, -2, 2, -3, 3];
    for (const i of panels) {
      const x = i * 1.365, y = 2.35, z = -5.43 + Math.abs(i) * .035;
      const w = i ? 1.27 : 1.34;
      const h = 4.62 - Math.abs(i) * .18;
      b.box(m.blackMetal, w + .04, h + .04, .13, [x, y, z - .075]);
      b.add(this.wall, new THREE.PlaneGeometry(w, h), xf([x,y,z]));
    }

    // Подвес. В центре медиатор с инкрустацией, по бокам четыре пары перьев.
    const y = 3.52, z = -3.65;
    for (const side of [-1, 1]) {
      for (const x of [.5, 2]) {
        b.rod(m.blackMetal, new THREE.Vector3(side*x, y + .12, z), new THREE.Vector3(side*x, LAYOUT.arch.h + .03, LAYOUT.arch.z + .12), .019);
      }
    }
    b.push(xf([0, y, z]));
    b.add(m.blackMetal, new THREE.CylinderGeometry(.845,.845,.105,64), xf([0,0,.075],[Math.PI/2,0,0]));
    for (const [radius,mat,tube] of [[.865,m.chrome,.022],[.825,this.trim,.023],[.705,this.amber,.009]] as const) {
      b.add(mat, new THREE.TorusGeometry(radius,tube,6,64),xf([0,0,.13]));
    }
    for (let i=0; i<36; i++) {
      const a = i * Math.PI / 18;
      b.add(this.amber,new THREE.CircleGeometry(.023,8),xf([.765*Math.cos(a),.765*Math.sin(a),.135]));
    }
    for (const side of [-1, 1]) {
      b.push(xf([0,0,0],[0,side * .065,0]));
      for (let k=0; k<4; k++) {
        const x = 2.75 - k * .405, y = .58 - k * .305;
        const root = .305 - k * .242;
        const wing = polygon([
          [side*.5,root], [side*x,y], [side*(x-.245),y-.255],
          [side*.525,root-.19],
        ]);
        b.add(m.blackMetal,plate(wing,.065,.03));
        b.add(m.truss,plate(wing,.022,.01),xf([0,0,.085]));
        b.add(k%2 ? this.trim : this.amber,plate(wing,.012,.004),xf([side*.033,root*.23,.124], [0,0,0],[.948,.76,1]));
        const lip = .142;
        b.rod(m.chrome,new THREE.Vector3(side*.6,root+.005,lip),new THREE.Vector3(side*(x-.066),y-.005,lip),.008,6);
        b.rod(m.blackMetal,new THREE.Vector3(side*.6,root-.184,lip),new THREE.Vector3(side*(x-.24),y-.254,lip),.01,6);
        for(let i=0;i<2;i++){
          const pos = i===0 ? .955 : x-.275;
          const dy=(pos-.5)/(x-.5);
          b.add(m.blackMetal,new THREE.CircleGeometry(.021,10),xf([side*pos,root+(y-root)*dy-.113,.149]));
          b.add(m.chrome,new THREE.CircleGeometry(.011,8),xf([side*pos,root+(y-root)*dy-.11,.151]));
        }
      }
      b.pop();
    }
    const pick = new THREE.Shape();
    pick.moveTo(0,-.694);
    pick.bezierCurveTo(-.275,-.545,-.755,.165,-.512,.405);
    pick.bezierCurveTo(-.332,.60,.332,.60,.512,.405);
    pick.bezierCurveTo(.755,.165,.275,-.545,0,-.694);
    b.add(this.trim,plate(pick,.025,.012),xf([0,0,.158]));
    b.add(m.blackMetal,plate(pick,.04,.018),xf([0,0,.204],[0,0,0],.90));
    const flash = polygon([[.032,.398],[.262,.398],[.056,.086],[.251,.086],[-.157,-.445],[-.039,-.064],[-.227,-.064]]);
    b.add(this.bolt,plate(flash,.027,.009),xf([0,0,.27]));
    b.pop();

    // Две батареи ламп по краям и по две узкие полосы рядом с экраном.
    for (const side of [-1, 1]) {
      for (const dist of [3.68, 6.1]) {
        const inner = dist < 4;
        const z = inner ? -3.5 : -1.15, base = inner ? 1.0 : 1.25;
        const rows = inner ? 8 : 12;
        const height = rows*.32;
        const cx = side * dist;
        b.box(m.blackMetal,.59,height+.11,.18,[cx,base+height*.5,z-.15]);
        for (let row=0; row<rows; row++) {
          const y = base + (row+.5)*.32;
          for (const dx of [-.128,.128]) {
            const x = cx + dx;
            b.add(m.truss, new THREE.CylinderGeometry(.118,.098,.09,12,1,true), xf([x,y,z-.035],[Math.PI/2,0,0]));
            this.banks.push(new THREE.Vector3(x,y,z+.013));
          }
        }
      }
    }
    this.lamps = new THREE.InstancedMesh(new THREE.CircleGeometry(1,24),m.lens,this.banks.length);
    this.banks.forEach((p,i)=>this.lamps.setMatrixAt(i, xf([p.x,p.y,p.z],[0,0,0],[.106,.106,.027])));
    this.group.add(this.lamps);
    b.build(this.group, false);
  }

  update(show: LightShow, glows: Glows) {
    const { beat, energy, env, flash, dip } = show;
    const output = (1 - .55*dip);
    const pulse = env * (Math.floor(beat)%2 ? .6 : 1) + flash;
    this.trim.emissive.setRGB(1,.34,.043).multiplyScalar((.47 + pulse*.61) * output);
    this.amber.emissive.setRGB(1,.62,.215).multiplyScalar((.17 + pulse*.27) * output);
    this.bolt.color.setRGB(1,.86,.54).multiplyScalar((2.7 + 2*pulse) * output);
    const u = this.wall.uniforms;
    u.uBeat.value = beat;
    u.uPulse.value = pulse;
    u.uDrive.value = energy;
    u.uPower.value = (.52 + energy*.37) * output;
    const wave = .5 + .5*Math.sin(beat * Math.PI*.5);
    for (let i=0; i<this.banks.length; i++) {
      const p = this.banks[i];
      const phase = p.x < 0 ? wave : 1-wave;
      const d = p.y - (1.3 + 2.7 * phase);
      const hot = Math.exp(-d*d*3.5) * (.6 + env + energy) + flash;
      const v = (.115 + hot*4.6 + show.thump*.43) * output;
      const c = this.color.setRGB(v,v*(.18+.16*hot),v*.105);
      this.lamps.setColorAt(i,c);
      if (i%4===0 && v>.35) glows.add(p,c.r*.12,c.g*.11,c.b*.11,.75,.14);
    }
    this.lamps.instanceColor!.needsUpdate = true;
  }
}
