// Декорация: фермы, подиум, барабаны, усилители, кейсы, стойки, мониторы, ковёр, кабели, гитара.
// Всё собирается из простых фигур Three.js. Чтобы сцена стоила мало вызовов отрисовки,
// неподвижные детали одного материала склеиваются в одну геометрию, а трубы ферм — один InstancedMesh.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { StageMaterials } from './materials';

/** Размеры сцены в метрах. Ось X — вправо, Y — вверх, Z — на зрителя. */
export const LAYOUT = {
  arch: { x: 4.5, z: -4.1, h: 4.82 },         // задняя арка: две стойки и балка
  side: { x: 5.35, z: 1.3, h: 8.0 },          // передние боковые стойки (уходят за кадр вверх)
  trussSize: 0.4,
  riser: { w: 4.7, h: 0.45, d: 3.0, z: -2.5 },
  kitScale: 1.48,
  rug: { w: 3.5, d: 1.69, z: 0.42 },
  ampScale: 1.24,
  ampL: { x: -3.8, z: -0.15, ry: 0.22 },
  ampR: { x: 3.8, z: -0.15, ry: -0.22 },
};

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Y_AXIS = V(0, 1, 0);

export function xf(pos: [number, number, number], rot: [number, number, number] = [0, 0, 0], scale: number | [number, number, number] = 1): THREE.Matrix4 {
  const s = typeof scale === 'number' ? V(scale, scale, scale) : V(...scale);
  return new THREE.Matrix4().compose(V(...pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], 'YXZ')), s);
}

/** Копит детали по материалам и в конце склеивает: один материал — один вызов отрисовки. */
export class Batcher {
  private parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private stack: THREE.Matrix4[] = [new THREE.Matrix4()];
  push(m: THREE.Matrix4) { this.stack.push(this.top.clone().multiply(m)); }
  pop() { this.stack.pop(); }
  get top() { return this.stack[this.stack.length - 1]; }
  add(mat: THREE.Material, geo: THREE.BufferGeometry, m?: THREE.Matrix4) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
    g.applyMatrix4(m ? this.top.clone().multiply(m) : this.top);
    let list = this.parts.get(mat);
    if (!list) this.parts.set(mat, (list = []));
    list.push(g);
  }
  box(mat: THREE.Material, w: number, h: number, d: number, pos: [number, number, number], rot?: [number, number, number]) {
    this.add(mat, new THREE.BoxGeometry(w, h, d), xf(pos, rot));
  }
  rounded(mat: THREE.Material,w: number,h: number,d: number,pos: [number,number,number],radius=.016) {
    this.add(mat, new RoundedBoxGeometry(w,h,d,1,radius), xf(pos));
  }
  wire(mat: THREE.Material, points: THREE.Vector3[], radius: number) {
    this.add(mat, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points),points.length*5,radius,5,false));
  }
  /** цилиндр между двумя точками */
  rod(mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, r: number, seg = 8) {
    const d = b.clone().sub(a), len = d.length();
    const q = new THREE.Quaternion().setFromUnitVectors(Y_AXIS, d.normalize());
    this.add(mat, new THREE.CylinderGeometry(r, r, len, seg, 1, false), new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, V(1, 1, 1)));
  }
  build(parent: THREE.Object3D, shadows = true) {
    for (const [mat, list] of this.parts) {
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = shadows; mesh.receiveShadow = shadows;
      mesh.matrixAutoUpdate = false;
      parent.add(mesh);
    }
    this.parts.clear();
  }
}

/** Трубы ферм: один InstancedMesh на все фермы сцены. */
class Tubes {
  private mats: THREE.Matrix4[] = [];
  add(a: THREE.Vector3, b: THREE.Vector3, r: number) {
    const d = b.clone().sub(a), len = d.length();
    const q = new THREE.Quaternion().setFromUnitVectors(Y_AXIS, d.normalize());
    this.mats.push(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, V(r, len, r)));
  }
  build(mat: THREE.Material): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 6, 1, true), mat, this.mats.length);
    this.mats.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    return mesh;
  }
  get count() { return this.mats.length; }
}

/** Коробчатая ферма от A до B: четыре пояса, перемычки и раскосы зигзагом на всех четырёх гранях. */
function boxTruss(tubes: Tubes, A: THREE.Vector3, B: THREE.Vector3, size: number) {
  const dir = B.clone().sub(A), len = dir.length();
  dir.normalize();
  const ref = Math.abs(dir.y) > 0.9 ? V(1, 0, 0) : V(0, 1, 0);
  const u = dir.clone().cross(ref).normalize(), v = dir.clone().cross(u).normalize();
  const h = size / 2;
  const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => u.clone().multiplyScalar(a * h).add(v.clone().multiplyScalar(b * h)));
  for (const c of corners) tubes.add(A.clone().add(c), B.clone().add(c), 0.028);
  const n = Math.max(1, Math.round(len / (size * 1.08))), step = len / n;
  const at = (i: number) => A.clone().add(dir.clone().multiplyScalar(i * step));
  for (let i = 0; i <= n; i++) {
    const P = at(i);
    for (let k = 0; k < 4; k++) tubes.add(P.clone().add(corners[k]), P.clone().add(corners[(k + 1) % 4]), 0.013);
  }
  for (let i = 0; i < n; i++) {
    const P0 = at(i), P1 = at(i + 1);
    for (let k = 0; k < 4; k++) {
      const a = corners[k], b = corners[(k + 1) % 4];
      if ((i + k) % 2 === 0) tubes.add(P0.clone().add(a), P1.clone().add(b), 0.013);
      else tubes.add(P0.clone().add(b), P1.clone().add(a), 0.013);
    }
  }
}

/** След предмета на полу — из них печётся карта «тени под предметами». */
export interface Footprint { x: number; z: number; w: number; d: number; ry: number; k: number }

export interface Cymbal { pivot: THREE.Group; ax: number; az: number; vx: number; vz: number; restX: number; restZ: number; size: number }

export interface StageSet {
  group: THREE.Group;
  cymbals: Cymbal[];
  bassHead: THREE.Mesh;
  ledStrip: THREE.Mesh;
  footprints: Footprint[];
  /** точки, где стоят тёплые лампы усилителей (для свечения) */
  ampGlows: THREE.Vector3[];
  /** точки приборов на фермах */
  disposables: THREE.BufferGeometry[];
}

// ───────────────────────── барабаны ─────────────────────────

function cymbalGeometry(r: number): THREE.BufferGeometry {
  const pts = [[.005,.042],[.025,.04],[.04,.034],[.058,.018],[r*.44,.013],[r*.63,.008],[r*.86,-.002],[r,-.01],[r,-.012]];
  const g = new THREE.LatheGeometry(pts.map(([x,y]) => new THREE.Vector2(x,y)),48);
  // развёртка «сверху», чтобы кольца текстуры легли по кругу
  const pos = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, 0.5 + pos.getX(i) / (2 * r), 0.5 + pos.getZ(i) / (2 * r));
  return g;
}

function tripod(b: Batcher, mat: THREE.Material, x: number, z: number, top: number, spread: number, r = 0.009, phase = 0) {
  for (let k = 0; k < 3; k++) {
    const a = phase + (k / 3) * Math.PI * 2;
    const dx = Math.cos(a)*spread, dz = Math.sin(a)*spread;
    b.rod(mat, V(x,top,z), V(x+dx,.01,z+dz),r,8);
    b.rod(mat, V(x,top*.19,z), V(x+dx*.61,top*.39,z+dz*.61), r*.66,6);
    b.add(mat, new THREE.CylinderGeometry(.017,.023,.03,8), xf([x+dx,.015,z+dz]));
  }
  b.rod(mat,V(x,top*.16,z),V(x,top+.04,z),r*1.55);
}

function drum(b: Batcher, m: StageMaterials, r: number, depth: number, pos: [number, number, number], rot: [number, number, number], lugs = 6) {
  b.push(xf(pos, rot));
  b.add(m.shell, new THREE.CylinderGeometry(r, r, depth, 32, 1, true));
  b.add(m.drumHead, new THREE.CircleGeometry(r * 0.985, 32), xf([0, depth / 2 + 0.004, 0], [-Math.PI / 2, 0, 0]));
  b.add(m.drumHead, new THREE.CircleGeometry(r * 0.985, 32), xf([0, -depth / 2 - 0.004, 0], [Math.PI / 2, 0, 0]));
  for (const side of [-1,1]) {
    const y=side*(depth/2+.004);
    b.add(m.blackMetal,new THREE.CylinderGeometry(r+.004,r+.004,.021,32,1,true),xf([0,y-side*.013,0]));
    b.add(m.chrome,new THREE.TorusGeometry(r+.005,.008,6,32),xf([0,y,0],[Math.PI/2,0,0]));
    b.add(m.chrome,new THREE.TorusGeometry(r+.006,.004,5,32),xf([0,y-side*.019,0],[Math.PI/2,0,0]));
  }
  for (let k = 0; k < lugs; k++) {
    const a = (k / lugs) * Math.PI * 2;
    b.push(xf([Math.cos(a)*(r+.014),0,Math.sin(a)*(r+.014)],[0,-a,0]));
    b.box(m.blackMetal,.022,depth*.52,.027,[-.004,0,0]);
    b.add(m.chrome,new THREE.CylinderGeometry(.012,.012,depth*.48,9),xf([.003,0,0]));
    b.rod(m.chrome,V(0,-depth/2,0),V(0,depth/2,0),.005,5);
    for (const side of [-1,1]) b.add(m.chrome,new THREE.CylinderGeometry(.013,.013,.016,6),xf([0,side*depth/2,0]));
    b.pop();
  }
  b.pop();
}

function buildDrumKit(b: Batcher, m: StageMaterials, anim: THREE.Group, out: { cymbals: Cymbal[]; bassHead: THREE.Mesh | null }, base: THREE.Matrix4) {
  b.push(base);
  // бочка: ось вдоль Z, лицом к зрителю
  const BR = 0.3, BD = 0.44, BY = 0.325, BZ = 0.28;
  b.add(m.shell, new THREE.CylinderGeometry(BR, BR, BD, 44, 1, true), xf([0, BY, BZ], [Math.PI / 2, 0, 0]));
  for (const z of [BZ+BD/2, BZ-BD/2]) {
    b.add(m.blackMetal,new THREE.TorusGeometry(BR+.006,.019,8,48),xf([0,BY,z]));
    b.add(m.chrome,new THREE.TorusGeometry(BR+.011,.005,6,48),xf([0,BY,z+.018]));
  }
  b.add(m.drumHead, new THREE.CircleGeometry(BR * 0.97, 40), xf([0, BY, BZ - BD / 2 - 0.004], [0, Math.PI, 0]));
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2 + 0.3;
    b.box(m.chrome, 0.024, 0.024, 0.2, [Math.cos(a) * (BR + 0.01), BY + Math.sin(a) * (BR + 0.01), BZ], [0, 0, a]);
    const x = Math.cos(a)*(BR+.018), y = BY + Math.sin(a)*(BR+.018);
    b.box(m.chrome,.035,.023,.043,[x,y,BZ+BD/2],[0,0,a]);
    b.add(m.blackMetal,new THREE.CylinderGeometry(.01,.01,.012,6),xf([x,y,BZ+BD/2+.022],[Math.PI/2,0,0]));
    b.rod(m.chrome, V(Math.cos(a) * (BR + 0.012), BY + Math.sin(a) * (BR + 0.012), BZ - BD / 2), V(Math.cos(a) * (BR + 0.012), BY + Math.sin(a) * (BR + 0.012), BZ + BD / 2), 0.004, 5);
  }
  for (const s of [-1, 1]) b.rod(m.chrome, V(s * BR * 0.92, BY - 0.06, BZ + 0.12), V(s * (BR + 0.2), 0.01, BZ + 0.3), 0.009, 6);
  // томы на бочке
  b.rod(m.chrome, V(0, BY + BR, BZ - 0.05), V(0, BY + BR + 0.26, BZ - 0.05), 0.014, 8);
  b.rod(m.chrome, V(-0.2, BY + BR + 0.22, BZ - 0.05), V(0.2, BY + BR + 0.22, BZ - 0.05), 0.011, 6);
  drum(b,m,.165,.212,[-.205,BY+BR+.21,BZ-.018],[-.21,.12,.1],8);
  drum(b,m,.187,.235,[.211,BY+BR+.2,BZ-.04],[-.18,.13,-.1],8);
  b.add(m.blackMetal,new THREE.CylinderGeometry(.032,.051,.08,12),xf([0,BY+BR+.02,BZ-.05]));
  // напольный том (слева от зрителя)
  const FX = -0.68, FZ = -0.3;
  drum(b, m, 0.232, 0.39, [FX, 0.5, FZ], [-0.05, 0, 0.03], 8);
  for (let k = 0; k < 3; k++) {
    const a = 0.5 + (k / 3) * Math.PI * 2;
    b.rod(m.chrome, V(FX + Math.cos(a) * 0.23, 0.56, FZ + Math.sin(a) * 0.23), V(FX + Math.cos(a) * 0.27, 0.01, FZ + Math.sin(a) * 0.27), 0.007, 6);
  }
  // Второй напольный том, с другой стороны установки.
  drum(b,m,.203,.335,[.719,.474,-.33],[-.04,.12,-.03],8);
  for (const sx of [-1,1]) b.rod(m.chrome,V(.719+sx*.2,.51,-.22),V(.719+sx*.24,.01,-.19),.009);
  // малый барабан
  drum(b, m, 0.178, 0.14, [0.44, 0.62, -0.18], [-0.12, 0, -0.06], 8);
  b.rod(m.chrome, V(0.44, 0.52, -0.18), V(0.44, 0.3, -0.18), 0.012, 6);
  tripod(b, m.chrome, 0.44, -0.18, 0.32, 0.26, 0.008, 0.4);
  // табурет
  b.add(m.rubber, new THREE.CylinderGeometry(0.17, 0.165, 0.09, 20), xf([0, 0.56, -0.62]));
  b.rod(m.chrome, V(0, 0.5, -0.62), V(0, 0.26, -0.62), 0.015, 6);
  tripod(b, m.chrome, 0, -0.62, 0.28, 0.24, 0.009, 1.1);
  // педаль бочки
  b.box(m.blackMetal, 0.09, 0.012, 0.26, [0, 0.03, BZ - BD / 2 - 0.16], [-0.25, 0, 0]);

  // тарелки: каждая на своей стойке, качается отдельно
  const cymbals: { x: number; y: number; z: number; r: number; tx: number; tz: number; boom?: [number, number] }[] = [
    { x: -.53, y: 1.27, z: .12, r: .241, tx: .21, tz: -.11, boom: [-.93,.12] },   // крэш слева
    { x: .49, y: 1.35, z: .16, r: .22, tx: .27, tz: .13, boom: [.98,-.39] },       // крэш справа
    { x: -.949, y: 1.01, z: -.46, r: .269, tx: .08, tz: -.22 },                         // райд
    { x: 1.01, y: 1.17, z: -.575, r: .223, tx: .18, tz: .22, boom:[1.199,-.71] },                            // чайна справа-сзади
  ];
  for (const c of cymbals) {
    const fx = c.boom ? c.boom[0] : c.x, fz = c.boom ? c.boom[1] : c.z;
    const joint = c.boom ? c.y - .245 : c.y;
    b.rod(m.chrome, V(fx, 0.34, fz), V(fx, joint, fz), 0.011, 6);
    b.rod(m.chrome, V(fx, 0.3, fz), V(fx, 0.6, fz), 0.015, 6);
    tripod(b, m.chrome, fx, fz, 0.36, 0.3, 0.009, c.x);
    for (const h of [.36,.61,joint]) {
      b.add(m.blackMetal,new THREE.CylinderGeometry(.022,.022,.029,10),xf([fx,h,fz]));
      b.rod(m.chrome,V(fx,h,fz),V(fx+.038,h,fz),.006,5);
    }
    if (c.boom) {
      const a = V(fx,joint,fz), arm = V(c.x,c.y-.047,c.z);
      b.rod(m.chrome,a.clone().lerp(arm,-.32),arm,.009,8);
      b.rod(m.blackMetal,a.clone().lerp(arm,-.32),a.clone().lerp(arm,-.19),.018,8);
      b.add(m.chrome,new THREE.SphereGeometry(.022,8,6), xf([fx,joint,fz]));
    }
    b.rod(m.chrome,V(c.x,c.y-.057,c.z),V(c.x,c.y+.081,c.z),.007);
    b.rod(m.rubber,V(c.x,c.y+.012,c.z),V(c.x,c.y+.053,c.z),.02);
    b.rod(m.chrome,V(c.x-.022,c.y+.073,c.z),V(c.x+.022,c.y+.073,c.z),.006);
    const pivot = new THREE.Group();
    pivot.position.set(c.x, c.y, c.z).applyMatrix4(base);
    pivot.scale.setScalar(LAYOUT.kitScale);
    const mesh = new THREE.Mesh(cymbalGeometry(c.r), m.cymbal);
    mesh.castShadow = true;
    pivot.add(mesh);
    pivot.rotation.set(c.tx, 0, c.tz);
    anim.add(pivot);
    out.cymbals.push({ pivot, ax: 0, az: 0, vx: 0, vz: 0, restX: c.tx, restZ: c.tz, size: c.r });
  }
  // хай-хэт (справа от зрителя): две тарелки, верхняя качается
  const HX = 0.94, HZ = 0.02, HY = 0.98;
  b.rod(m.chrome, V(HX, 0.02, HZ), V(HX, HY + 0.2, HZ), 0.009, 6);
  tripod(b, m.chrome, HX, HZ, 0.34, 0.27, 0.008, 2.2);
  b.add(m.cymbal, cymbalGeometry(0.178), xf([HX, HY - 0.016, HZ], [Math.PI, 0, 0]));
  {
    const pivot = new THREE.Group();
    pivot.position.set(HX, HY + 0.012, HZ).applyMatrix4(base);
    pivot.scale.setScalar(LAYOUT.kitScale);
    const mesh = new THREE.Mesh(cymbalGeometry(0.178), m.cymbal);
    mesh.castShadow = true;
    pivot.add(mesh);
    anim.add(pivot);
    out.cymbals.push({ pivot, ax: 0, az: 0, vx: 0, vz: 0, restX: 0, restZ: 0, size: 0.12 });
  }
  // передний пластик бочки — отдельной деталью: он «дышит» на ударе
  const head = new THREE.Mesh(new THREE.CircleGeometry(BR * 0.975, 48), m.bassHead);
  head.position.set(0, BY, BZ + BD / 2 + 0.004).applyMatrix4(base);
  head.scale.setScalar(LAYOUT.kitScale);
  anim.add(head);
  out.bassHead = head;
  b.pop();
}

// ───────────────────────── усилители, кейсы, стойки ─────────────────────────

function corners(b: Batcher, mat: THREE.Material, w: number, h: number, d: number, cy: number, s = 0.05) {
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    b.box(mat, s, s, s, [sx * (w / 2 - s / 2 + 0.006), cy + sy * (h / 2 - s / 2 + 0.006), sz * (d / 2 - s / 2 + 0.006)]);
  }
}

function casters(b: Batcher, m: StageMaterials, w: number, d: number, r = 0.045) {
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * (w / 2 - 0.09), z = sz * (d / 2 - 0.09);
    b.add(m.rubber, new THREE.CylinderGeometry(r, r, 0.035, 12), xf([x, r, z], [0, 0.4 * sx, Math.PI / 2]));
    b.box(m.chrome, 0.06, 0.02, 0.07, [x, r * 2 + 0.01, z]);
  }
}

/** Стек: кабинет с тканевой решёткой и «голова» с лампами. Возвращает точку свечения ламп (в локальных координатах). */
function buildAmpStack(b: Batcher, m: StageMaterials, big = true): THREE.Vector3 {
  const W = big ? 1.02 : 0.78, H = big ? 1.3 : 0.74, D = big ? 0.5 : 0.4, lift = 0.1;
  const cy = lift + H / 2;
  casters(b, m, W, D);
  b.rounded(m.tolex, W, H, D, [0, cy, 0],.032);
  b.box(m.grille, W - 0.13, H - 0.13, 0.02, [0, cy, D / 2 + 0.004]);
  // светлый кант вокруг решётки
  const t = 0.016;
  b.box(m.truss, W - 0.11, t, 0.026, [0, cy + (H - 0.13) / 2, D / 2 + 0.006]);
  b.box(m.truss, W - 0.11, t, 0.026, [0, cy - (H - 0.13) / 2, D / 2 + 0.006]);
  b.box(m.truss, t, H - 0.11, 0.026, [(W - 0.13) / 2, cy, D / 2 + 0.006]);
  b.box(m.truss, t, H - 0.11, 0.026, [-(W - 0.13) / 2, cy, D / 2 + 0.006]);
  for (const x of [-(W/2)+.045,W/2-.045]) for (const y of [-H/2+.047,H/2-.047,0]) {
    b.add(m.chrome,new THREE.CylinderGeometry(.009,.013,.007,8),xf([x,cy+y,D/2+.003],[Math.PI/2,0,0]));
  }
  corners(b, m.blackMetal, W, H, D, cy);
  for (const s of [-1, 1]) b.box(m.blackMetal, 0.02, 0.1, 0.2, [s * (W / 2 + 0.008), cy + H * 0.18, 0]);
  // голова
  const hw = W * 0.86, hh = big ? 0.36 : 0.3, hd = D * 0.84, hy = lift + H + hh / 2 + 0.012;
  b.rounded(m.tolex, hw, hh, hd, [0, hy, 0],.021);
  b.add(m.ampFace, new THREE.PlaneGeometry(hw - 0.05, hh - 0.05), xf([0, hy, hd / 2 + 0.003]));
  for (let k=0; k<9; k++) {
    const x=(70+44*k-256)/512*(hw-.05), y=hy-(152-96)/192*(hh-.05);
    b.add(m.blackMetal,new THREE.CylinderGeometry(.018,.021,.023,10),xf([x,y,hd/2+.011],[Math.PI/2,0,0]));
    b.box(m.drumHead,.002,.012,.001,[x,y,hd/2+.023],[0,0,k*1.953]);
  }
  corners(b, m.blackMetal, hw, hh, hd, hy, 0.04);
  b.box(m.rubber, 0.26, 0.018, 0.035, [0, hy + hh / 2 + 0.012, 0]);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(m.rubber, 0.05, 0.012, 0.05, [sx * (hw / 2 - 0.08), lift + H + 0.006, sz * (hd / 2 - 0.07)]);
  return V(0, hy + 0.03, hd / 2 + 0.05);
}

function buildCase(b: Batcher, m: StageMaterials, w: number, h: number, d: number, wheels = true) {
  const lift = wheels ? 0.105 : 0.0;
  if (wheels) casters(b, m, w, d, 0.05);
  const cy = lift + h / 2;
  b.box(m.casePanel, w - 0.02, h - 0.02, d - 0.02, [0, cy, 0]);
  const e = 0.036;
  for (const sy of [-1, 1]) {
    b.box(m.truss, w, e, e, [0, cy + sy * (h / 2 - e / 2), d / 2 - e / 2]);
    b.box(m.truss, w, e, e, [0, cy + sy * (h / 2 - e / 2), -(d / 2 - e / 2)]);
    b.box(m.truss, e, e, d, [w / 2 - e / 2, cy + sy * (h / 2 - e / 2), 0]);
    b.box(m.truss, e, e, d, [-(w / 2 - e / 2), cy + sy * (h / 2 - e / 2), 0]);
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(m.truss, e, h, e, [sx * (w / 2 - e / 2), cy, sz * (d / 2 - e / 2)]);
  // шов крышки
  const seam = cy + h * 0.2;
  b.box(m.truss, w + 0.004, 0.03, d + 0.004, [0, seam, 0]);
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    b.add(m.chrome, new THREE.SphereGeometry(0.042, 10, 8), xf([sx * (w / 2 - 0.012), cy + sy * (h / 2 - 0.012), sz * (d / 2 - 0.012)]));
  }
  for (const sx of [-0.3, 0.3]) {
    b.box(m.chrome, 0.09, 0.1, 0.014, [sx * w, seam, d / 2 + 0.006]);
    b.box(m.blackMetal, 0.04, 0.05, 0.02, [sx * w, seam, d / 2 + 0.012]);
  }
  for (const sx of [-1, 1]) {
    b.box(m.blackMetal, 0.016, 0.15, 0.22, [sx * (w / 2 + 0.002), cy - h * 0.12, 0]);
    b.box(m.chrome, 0.02, 0.02, 0.16, [sx * (w / 2 + 0.014), cy - h * 0.12, 0]);
  }
}

function buildMicStand(b: Batcher, m: StageMaterials, lean: number) {
  const hub = 0.3;
  tripod(b, m.blackMetal, 0, 0, hub, 0.34, 0.011, 0.5);
  b.rod(m.blackMetal, V(0, 0.22, 0), V(0, 0.95, 0), 0.014, 8);
  b.rod(m.chrome, V(0, 0.9, 0), V(0, 1.52, 0), 0.009, 8);
  b.add(m.blackMetal, new THREE.CylinderGeometry(0.022, 0.022, 0.07, 10), xf([0, 0.95, 0]));
  b.add(m.blackMetal, new THREE.SphereGeometry(0.03, 10, 8), xf([0, 1.53, 0]));
  // журавль: от противовеса через шарнир к микрофону
  const tip = V(lean * 0.62, 1.53 + 0.44, 0.16), tail = V(-lean * 0.3, 1.53 - 0.2, -0.08);
  b.rod(m.chrome, tail, tip, 0.008, 6);
  b.add(m.blackMetal, new THREE.CylinderGeometry(0.02, 0.02, 0.1, 8), xf([tail.x, tail.y, tail.z], [0, 0, lean * 0.95]));
  // микрофон смотрит вниз-назад, к музыканту
  const micDir = V(lean * 0.25, -0.75, -0.55).normalize();
  const a = tip.clone(), c = tip.clone().add(micDir.clone().multiplyScalar(0.17));
  b.rod(m.blackMetal, a, c, 0.018, 10);
  const capsule = c.clone().addScaledVector(micDir,.026);
  b.add(m.meshGrille,new THREE.SphereGeometry(.037,12,10),xf([capsule.x,capsule.y,capsule.z]));
  b.rod(m.chrome,c.clone().addScaledVector(micDir,.016),c.clone().addScaledVector(micDir,.024),.038,12);
  b.rod(m.truss,tip,tip.clone().addScaledVector(micDir,-.058),.013,9);
  // Кабель с провисом у разъёма, петля на журавле и спуск вдоль стойки.
  b.wire(m.rubber,[tip.clone().addScaledVector(micDir,-.058),V(lean*.66,2.085,.22),V(lean*.81,1.91,.25),V(lean*.62,1.7,.2),V(lean*.24,1.661,.078),V(0,1.51,.027),V(-.038*lean,.93,.03),V(.026*lean,.23,.045),V(.085*lean,.025,.081),V(.28*lean,.013,.01)],.006);
}

/** Напольный монитор: клин, решёткой к музыкантам (к зрителю — спиной). */
function buildMonitor(b: Batcher, m: StageMaterials) {
  const w = 0.86;
  const s = new THREE.Shape();
  s.moveTo(-0.34, 0); s.lineTo(0.3, 0); s.lineTo(0.3, 0.3); s.lineTo(0.13, 0.5); s.lineTo(-0.34, 0.16); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 2, steps: 1 });
  g.translate(0, 0, -w / 2);
  // профиль в плоскости (Z, Y): поворачиваем, чтобы вытягивание шло по X; x профиля → +Z (к зрителю)
  b.add(m.tolex, g, xf([0, 0, 0], [0, -Math.PI / 2, 0]));
  // решётка на скошенной грани, смотрящей на музыкантов (в −Z и вверх)
  const ax = -0.34, ay = 0.16, bx = 0.13, by = 0.5;
  const len = Math.hypot(bx - ax, by - ay);
  const e = V(0, (by - ay) / len, (bx - ax) / len), n = V(0, (bx - ax) / len, -(by - ay) / len);
  const face = new THREE.Matrix4().makeBasis(V(-1, 0, 0), e, n).setPosition(0, (ay + by) / 2 + n.y * 0.016, (ax + bx) / 2 + n.z * 0.016);
  b.add(m.meshGrille, new THREE.PlaneGeometry(w - 0.1, len - 0.07), face);
  // спинка (к зрителю): утопленная ручка, шильдик, металлические уголки и кант — иначе это просто чёрный ящик
  const cx = 0.3, hy = 0.15;
  b.box(m.blackMetal, 0.24, 0.085, 0.012, [0, hy, cx + 0.014]);
  b.box(m.chrome, 0.17, 0.014, 0.018, [0, hy, cx + 0.024]);
  b.box(m.truss, 0.12, 0.03, 0.008, [w / 2 - 0.16, 0.245, cx + 0.014]);
  for (const sx of [-1, 1]) {
    b.box(m.truss, 0.06, 0.06, 0.06, [sx * (w / 2 - 0.018), 0.03, cx - 0.018]);
    b.box(m.truss, 0.05, 0.05, 0.05, [sx * (w / 2 - 0.014), 0.285, cx - 0.014]);
    // боковая ручка-ниша
    b.box(m.blackMetal, 0.012, 0.09, 0.2, [sx * (w / 2 + 0.014), 0.14, 0.02]);
  }
  // верхняя скошенная грань, обращённая к зрителю: кант по рёбрам
  for (const sx of [-1, 1]) b.rod(m.truss, V(sx * (w / 2 - 0.004), 0.3, 0.3), V(sx * (w / 2 - 0.004), 0.5, 0.13), 0.008, 5);
  b.rod(m.truss, V(-w / 2, 0.502, 0.13), V(w / 2, 0.502, 0.13), 0.008, 5);
  b.rod(m.truss, V(-w / 2, 0.302, 0.302), V(w / 2, 0.302, 0.302), 0.007, 5);
}

function buildGuitar(b: Batcher, m: StageMaterials, base: THREE.Matrix4) {
  // корпус — «восьмёрка», вытянутая из контура
  const s = new THREE.Shape();
  s.moveTo(0, -0.245);
  s.bezierCurveTo(0.17, -0.25, 0.215, -0.13, 0.2, -0.04);
  s.bezierCurveTo(0.19, 0.02, 0.125, 0.03, 0.13, 0.09);
  s.bezierCurveTo(0.14, 0.15, 0.165, 0.17, 0.15, 0.22);
  s.bezierCurveTo(0.13, 0.275, 0.06, 0.27, 0, 0.27);
  s.bezierCurveTo(-0.06, 0.27, -0.13, 0.275, -0.15, 0.22);
  s.bezierCurveTo(-0.165, 0.17, -0.14, 0.15, -0.13, 0.09);
  s.bezierCurveTo(-0.125, 0.03, -0.19, 0.02, -0.2, -0.04);
  s.bezierCurveTo(-0.215, -0.13, -0.17, -0.25, 0, -0.245);
  const bodyGeo = new THREE.ExtrudeGeometry(s, { depth: 0.1, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2, curveSegments: 20 });
  bodyGeo.translate(0, 0, -0.05);
  b.push(base.clone().multiply(xf([0, 0.36, 0], [-0.2, 0, 0])));
  b.add(m.woodDark, bodyGeo);
  // Светлый кант, дека с рисунком древесины и обводкой резонаторного отверстия.
  b.add(m.drumHead, new THREE.ShapeGeometry(s,20), xf([0,0,.0562]));
  const top = new THREE.ShapeGeometry(s,20);
  const pos=top.getAttribute('position'), uv=top.getAttribute('uv');
  for (let i=0; i<pos.count; i++) uv.setXY(i,pos.getX(i)/.41+.5,(pos.getY(i)+.245)/.515);
  b.add(m.soundboard,top,xf([0,0,.0566], [0,0,0],.952));
  b.add(m.rubber, new THREE.CircleGeometry(0.052, 32), xf([0, 0.099, 0.0575]));
  b.box(m.drumHead, .071,.005,.004,[0,-.094,.067]);
  b.box(m.drumHead, .055,.007,.006,[0,.73,.066]);
  b.box(m.woodDark, 0.15, 0.03, 0.012, [0, -0.1, 0.06]);
  b.box(m.woodDark, 0.052, 0.5, 0.022, [0, 0.5, 0.047]);
  b.box(m.rubber, 0.05, 0.47, 0.006, [0, 0.49, 0.061]);
  b.box(m.woodDark, 0.076, 0.17, 0.018, [0, 0.835, 0.04], [0.1, 0, 0]);
  for (let k = 0; k < 6; k++) {
    const x = -0.018 + k * 0.0072;
    b.box(m.chrome, .0018, .845, .0018, [x, .322, .07]);
    const side = k < 3 ? -1 : 1, peg = .79 + (k % 3)*.045;
    b.add(m.chrome, new THREE.CylinderGeometry(.005,.005,.024,8), xf([side*.042,peg,.04], [0,0,Math.PI/2]));
    b.add(m.drumHead, new THREE.SphereGeometry(.012,8,5), xf([side*.058,peg,.04]));
    b.add(m.drumHead, new THREE.CircleGeometry(.003,6), xf([x,-.107,.068]));
  }
  for (let k=1; k<=17; k++) {
    const y = .73 - .84 * (1 - Math.pow(2, -k/12));
    b.box(m.chrome,.05,.0028,.002,[0,y,.065]);
    if ([3,5,7,9,12,15].includes(k)) b.add(m.drumHead,new THREE.CircleGeometry(.006,8),xf([0,y+.014,.065]));
  }
  b.pop();
  // стойка
  b.push(base);
  b.rod(m.blackMetal, V(-0.17, 0.0, 0.2), V(0, 0.5, -0.1), 0.011, 6);
  b.rod(m.blackMetal, V(0.17, 0.0, 0.2), V(0, 0.5, -0.1), 0.011, 6);
  b.rod(m.blackMetal, V(0, 0.0, -0.3), V(0, 0.5, -0.1), 0.011, 6);
  b.rod(m.blackMetal, V(-0.14, 0.09, 0.14), V(0.14, 0.09, 0.14), 0.011, 6);
  b.rod(m.rubber, V(-0.12, 0.09, 0.14), V(-0.12, 0.1, 0.25), 0.012, 6);
  b.rod(m.rubber, V(0.12, 0.09, 0.14), V(0.12, 0.1, 0.25), 0.012, 6);
  b.pop();
}

/** За кулисами висит плотный занавес. Крупные складки ловят боковой свет. */
function buildCurtains(b: Batcher, m: StageMaterials) {
  for (const side of [-1,1]) {
    const cloth = new THREE.PlaneGeometry(13,10,196,7);
    const position = cloth.getAttribute('position');
    for (let i=0; i<position.count; i++) {
      const x=position.getX(i), y=position.getY(i);
      const t=x+.036*Math.sin(y*.36+x*1.1);
      const z=.225*Math.sin(t*8.81)+.063*Math.cos(t*18.73)+.047*Math.cos(t*5.37+y*.17);
      position.setZ(i,z);
    }
    cloth.computeVertexNormals();
    b.add(m.skirt,cloth,xf([side*11.15,5,-6.3],[0,-side*.2,0]));
  }
}

/** Эффекты перед микрофонной стойкой и короткие патч-кабели между ними. */
function buildPedals(b: Batcher, m: StageMaterials) {
  b.push(xf([-1.52,.025,1.23],[-.088,.22,0]));
  b.rounded(m.blackMetal,.78,.067,.35,[0,.032,0]);
  const led = new THREE.MeshBasicMaterial({color:'#ffc260'});
  for (let i=0; i<4; i++) {
    const x=(i-1.5)*.176;
    b.rounded([m.truss,m.shell,m.blackMetal,m.woodDark][i],.146,.069,.264,[x,.099,0],.009);
    b.add(m.chrome,new THREE.CylinderGeometry(.019,.022,.027,10),xf([x,.15,-.078]));
    b.add(led,new THREE.CylinderGeometry(.009,.009,.012,8),xf([x,.14,-.021]));
    for (let k=-1; k<=1; k++) {
      b.add(m.blackMetal,new THREE.CylinderGeometry(.016,.02,.034,10),xf([x+k*.043,.148,.078]));
    }
    if (i<3) b.wire(m.rubber,[V(x+.073,.093,.03),V(x+.085,.09,.15),V(x+.096,.084,.16),V(x+.102,.091,.03)],.006);
  }
  b.pop();
}

/** Тросы подвеса и петли силовых кабелей на верхних фермах. */
function buildPowerLines(b: Batcher, m: StageMaterials) {
  const { x,h,z } = LAYOUT.arch;
  for (const side of [-1,1]) {
    for (let i=0; i<3; i++) {
      const y=h+.14+(i-1)*.035;
      b.wire(m.rubber, [
        V(side*.31,y,z),V(side*1.92,y-.1-i*.074,z+.17),V(side*2.62,y,z+.1),
        V(side*3.73,y-.26+i*.049,z+.11),V(side*x,h+.2,z+.04),
        V(side*4.83,y-.3-i*.06,-2.13),V(side*5.24,h+.08,.22),
        V(side*5.52,y-.74,.9),V(side*5.32,2.2,1.3),V(side*5.3,.06,1.3)
      ],.014);
    }
    for (const x of [1.3,2.6,3.8]) {
      b.wire(m.rubber,[
        V(side*x,h+.1,z),V(side*(x+.26),h-.08,z-.09),
        V(side*(x+.19),h-.38,z-.09),V(side*x,h-.14,z-.08)
      ],.011);
    }
    for (const x of [3.68,6.1]) for (const dx of [-.2,.2]){
      const inner=x<4, z=inner ? -3.6:-1.32;
      b.rod(m.truss,V(side*x+dx,inner ? 3.6:5.11,z),V(side*x+dx,7,z),.013);
    }
  }
}

// ───────────────────────── сборка сцены ─────────────────────────

export function buildSet(m: StageMaterials): StageSet {
  const group = new THREE.Group();
  group.name = 'st3-set';
  const anim = new THREE.Group();
  group.add(anim);
  const b = new Batcher();
  const tubes = new Tubes();
  const footprints: Footprint[] = [];
  const ampGlows: THREE.Vector3[] = [];
  const L = LAYOUT, ts = L.trussSize;

  // фермы: задняя арка
  const A = L.arch;
  boxTruss(tubes, V(-A.x, 0.08, A.z), V(-A.x, A.h, A.z), ts);
  boxTruss(tubes, V(A.x, 0.08, A.z), V(A.x, A.h, A.z), ts);
  boxTruss(tubes, V(-A.x - ts / 2, A.h + ts / 2, A.z), V(A.x + ts / 2, A.h + ts / 2, A.z), ts);
  // передние боковые стойки и балки от них к углам арки. Балка идёт на одной высоте с аркой:
  // в кадре из-за перспективы она уходит в верхний угол, к вершине арки
  const S = L.side;
  for (const s of [-1, 1]) {
    boxTruss(tubes, V(s * S.x, 0.08, S.z), V(s * S.x, S.h, S.z), ts);
    boxTruss(tubes, V(s * S.x, A.h + ts / 2, S.z - ts / 2), V(s * (A.x + 0.1), A.h + ts / 2, A.z + ts / 2), ts);
    b.box(m.blackMetal, 0.72, 0.07, 0.72, [s * S.x, 0.035, S.z]);
    b.box(m.blackMetal, 0.72, 0.07, 0.72, [s * A.x, 0.035, A.z]);
    b.box(m.truss, ts + 0.06, ts + 0.06, ts + 0.06, [s * A.x, A.h + ts / 2, A.z]);
    footprints.push({ x: s * S.x, z: S.z, w: 0.8, d: 0.8, ry: 0, k: 0.7 }, { x: s * A.x, z: A.z, w: 0.8, d: 0.8, ry: 0, k: 0.7 });
  }
  group.add(tubes.build(m.truss));
  buildPowerLines(b,m);
  buildCurtains(b,m);
  buildPedals(b,m);
  footprints.push({ x:-1.52,z:1.23,w:.8,d:.4,ry:.22,k:.93 });

  // подиум барабанов
  const R = L.riser;
  b.box(m.deck, R.w, 0.06, R.d, [0, R.h - 0.03, R.z]);
  b.box(m.skirt, R.w - 0.06, R.h - 0.06, R.d - 0.06, [0, (R.h - 0.06) / 2, R.z]);
  b.box(m.truss, R.w + 0.01, 0.022, 0.03, [0, R.h - 0.011, R.z + R.d / 2]);
  for (let i = 0; i <= 5; i++) b.box(m.blackMetal, 0.04, R.h - 0.06, 0.04, [-R.w / 2 + 0.02 + (i * (R.w - 0.04)) / 5, (R.h - 0.06) / 2, R.z + R.d / 2 - 0.02]);
  footprints.push({ x: 0, z: R.z, w: R.w + 0.3, d: R.d + 0.3, ry: 0, k: 0.95 });

  // светодиодная лента по переднему краю подиума — «рампа», мигает на попаданиях
  const ledStrip = new THREE.Mesh(new THREE.BoxGeometry(R.w - 0.1, 0.028, 0.02), new THREE.MeshBasicMaterial({ color: '#ffac3d', fog: false }));
  ledStrip.position.set(0, R.h - 0.085, R.z + R.d / 2 + 0.012);
  group.add(ledStrip);

  // барабаны
  const kit = { cymbals: [] as Cymbal[], bassHead: null as THREE.Mesh | null };
  buildDrumKit(b, m, anim, kit, xf([0, R.h, R.z + 0.12], [0, 0, 0], L.kitScale));

  // ковёр
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(L.rug.w, L.rug.d), m.rug);
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.012, L.rug.z);
  rug.receiveShadow = true;
  group.add(rug);

  // усилители: по большому стеку слева и справа
  for (const amp of [L.ampL, L.ampR]) {
    const base = xf([amp.x, 0, amp.z], [0, amp.ry, 0], L.ampScale);
    b.push(base);
    const glow = buildAmpStack(b, m, true);
    b.pop();
    ampGlows.push(glow.applyMatrix4(base));
    footprints.push({ x: amp.x, z: amp.z, w: 1.25 * L.ampScale, d: 0.75 * L.ampScale, ry: amp.ry, k: 0.9 });
  }
  // слева — второй стек поменьше на кейсе (закрывает край подиума), справа — кейс
  {
    const base = xf([-2.72, 0, -0.62], [0, 0.14, 0], 1.18);
    b.push(base);
    buildCase(b, m, 0.92, 0.36, 0.52, false);
    b.push(xf([0, 0.36, 0]));
    const glow = buildAmpStack(b, m, false);
    b.pop(); b.pop();
    ampGlows.push(glow.add(V(0, 0.36, 0)).applyMatrix4(base));
    footprints.push({ x: -2.72, z: -0.62, w: 1.3, d: 0.8, ry: 0.14, k: 0.85 });
  }
  {
    const base = xf([2.78, 0, -0.66], [0, -0.12, 0]);
    b.push(base);
    buildCase(b, m, 1.0, 0.62, 0.56, true);
    b.pop();
    footprints.push({ x: 2.78, z: -0.66, w: 1.15, d: 0.7, ry: -0.12, k: 0.85 });
  }

  // кейсы по краям: x, z, поворот, ширина, высота, глубина
  const cases: [number, number, number, number, number, number][] = [
    [-4.55, 2.2, 0.26, 1.4, 0.8, 0.78],
    [4.7, 2.1, -0.22, 1.3, 0.76, 0.74],
    [-5.35, -1.5, 0.1, 1.1, 0.6, 0.6],
    [5.3, -1.4, -0.12, 1.15, 0.9, 0.62],
  ];
  for (const [x, z, ry, w, h, d] of cases) {
    b.push(xf([x, 0, z], [0, ry, 0]));
    buildCase(b, m, w, h, d, true);
    b.pop();
    footprints.push({ x, z, w: w + 0.2, d: d + 0.2, ry, k: 0.85 });
  }
  // маленький кейс сверху на правом
  b.push(xf([4.74, 0.76 + 0.105, 2.12], [0, -0.6, 0]));
  buildCase(b, m, 0.7, 0.34, 0.5, false);
  b.pop();

  // стойки микрофонов
  for (const s of [-1, 1]) {
    b.push(xf([s * 2.4, 0, 0.55], [0, s * 0.3, 0], 1.06));
    buildMicStand(b, m, -s);
    b.pop();
    footprints.push({ x: s * 2.4, z: 0.55, w: 0.5, d: 0.5, ry: 0, k: 0.4 });
  }

  // мониторы у переднего края
  for (const s of [-1, 1]) {
    b.push(xf([s * 2.85, 0, 2.0], [0, -s * 0.34, 0], 1.3));
    buildMonitor(b, m);
    b.pop();
    footprints.push({ x: s * 2.85, z: 2.0, w: 1.35, d: 1.05, ry: -s * 0.34, k: 0.9 });
  }

  // акустическая гитара на стойке — игра всё-таки про неё
  buildGuitar(b, m, xf([1.62, 0, .78], [0, -.27, 0], 1.32));
  footprints.push({ x: 1.62, z: .78, w: .71, d: .68, ry: -.27, k: .92 });

  // кабели по полу
  const cable = (pts: [number, number][], r = 0.013) => {
    const curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => V(x, r, z)));
    b.add(m.rubber, new THREE.TubeGeometry(curve, pts.length * 10, r, 5, false));
  };
  cable([[-3.6, 0.3], [-3.4, 1.1], [-4.0, 1.7], [-3.6, 2.4], [-3.2, 2.5]]);
  cable([[3.6, 0.3], [3.75, 1.2], [4.1, 1.6], [3.5, 2.5], [3.15, 2.5]]);
  cable([[-2.4, 0.55], [-1.9, 1.3], [-1.0, 1.9], [-1.9, 2.7], [-2.6, 2.75]], 0.01);
  cable([[2.4, 0.55], [2.2, 1.4], [1.3, 2.0], [2.1, 2.7], [2.7, 2.75]], 0.01);
  cable([[-2.6, -0.2], [-2.0, 0.1], [-2.5, 0.4], [-2.4, 0.55]], 0.01);
  cable([[1.66, 1.08], [1.9, 1.55], [2.9, 0.5], [3.5, 0.2]], 0.01);
  b.wire(m.rubber,[V(-1.95,.1,1.29),V(-2.15,.032,1.44),V(-2.42,.02,1.02),V(-3.25,.019,.79),V(-3.29,.08,.14)],.012);
  b.wire(m.rubber,[V(-1.15,.095,1.21),V(-.91,.018,1.38),V(-.86,.015,1.67),V(-1.68,.014,1.84),V(-2.63,.017,1.67)],.009);
  b.wire(m.rubber,[V(-3.12,1.76,.18),V(-3.33,1.72,.52),V(-3.24,.71,.41),V(-3.12,.028,.61),V(-3.58,.021,1.1)],.007);

  b.build(group);
  return { group, cymbals: kit.cymbals, bassHead: kit.bassHead!, ledStrip, footprints, ampGlows, disposables: [] };
}

/** Запечь мягкие тени под предметами в текстуру для пола (мир XZ → UV, квадрат side × side метров вокруг нуля). */
export function bakeContactShadows(footprints: Footprint[], side = 24): THREE.CanvasTexture {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, S, S);
  const px = S / side;
  for (const pass of [{ blur: 0.55, a: 0.55, grow: 0.5 }, { blur: 0.16, a: 0.8, grow: 0.06 }]) {
    g.filter = `blur(${Math.round(pass.blur * px)}px)`;
    for (const f of footprints) {
      g.save();
      g.translate(S / 2 + f.x * px, S / 2 + f.z * px);
      g.rotate(-f.ry);
      g.fillStyle = `rgba(0,0,0,${pass.a * f.k})`;
      const w = (f.w + pass.grow) * px, d = (f.d + pass.grow) * px;
      g.beginPath(); g.roundRect(-w / 2, -d / 2, w, d, Math.min(w, d) * 0.25); g.fill();
      g.restore();
    }
  }
  g.filter = 'none';
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.flipY = false;
  return t;
}
