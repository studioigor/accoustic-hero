// Камера: четыре режима, плавный перелёт между ними, «дыхание» и микротряска на сильных событиях.
// Сцену в кадре двигает не наклон камеры, а сдвиг объектива (как у архитектурной съёмки): вертикали ферм
// остаются вертикальными, а сцена уходит в верхние 55–60 % кадра, под ленту нот — пустой пол.
import * as THREE from 'three';
import type { StageMode } from './stage3d';

interface Pose { pos: THREE.Vector3; look: THREE.Vector3; fov: number; shiftX: number; shiftY: number }

const pose = (p: [number, number, number], l: [number, number, number], fov: number, shiftX = 0, shiftY = 0): Pose =>
  ({ pos: new THREE.Vector3(...p), look: new THREE.Vector3(...l), fov, shiftX, shiftY });

/** Позы режимов. shiftY > 0 поднимает сцену в кадре, shiftX > 0 сдвигает вправо (доли половины кадра). */
export const POSES: Record<StageMode, Pose> = {
  // За гитарой видна установка, сдвинутая к центру кадра.
  title: pose([0,1.2,11.2],[-1.1,1.55,-2.5],39,0,.12),
  // Меню с широким планом сцены между панелями.
  menu: pose([-1.7,1.63,9.75],[0,1.86,-2.9],40,0,.075),
  // игра: фронтальный кадр, сцена в верхних 58 %
  play: pose([0, 1.58, 10.0], [0, 1.57, -3], 43, 0, .33),
  // результат: ленты нет, карточка слева, сцена с салютом — справа, чуть сверху
  result: pose([-4.6, 2.2, 7.8], [-3.2, 1.7, -3.2], 40, 0, 0),
};

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 160);
  private from: Pose = clonePose(POSES.title);
  private to: Pose = clonePose(POSES.title);
  private cur: Pose = clonePose(POSES.title);
  private t = 1;
  private dur = 1.3;
  private mode: StageMode = 'title';
  private modeTime = 0;
  private shake = 0;
  private height = 1080;
  private aspect = 16 / 9;

  setMode(mode: StageMode, instant = false) {
    this.mode = mode;
    this.modeTime = 0;
    this.from = clonePose(this.cur);
    this.to = clonePose(POSES[mode]);
    this.t = instant ? 1 : 0;
    if (instant) this.cur = clonePose(this.to);
  }

  setSize(width: number, height: number) { this.height = height; this.aspect = width / height; }

  /** Микротряска: amount — примерно в пикселях экрана (1–2). */
  kick(amount: number) { this.shake = Math.min(3, Math.max(this.shake, amount)); }

  update(dt: number, time: number, energy: number, thump: number) {
    this.modeTime += dt;
    if (this.t < 1) this.t = Math.min(1, this.t + dt / this.dur);
    const k = ease(this.t);
    const c = this.cur;
    c.pos.lerpVectors(this.from.pos, this.to.pos, k);
    c.look.lerpVectors(this.from.look, this.to.look, k);
    c.fov = this.from.fov + (this.to.fov - this.from.fov) * k;
    c.shiftX = this.from.shiftX + (this.to.shiftX - this.from.shiftX) * k;
    c.shiftY = this.from.shiftY + (this.to.shiftY - this.from.shiftY) * k;

    const cam = this.camera;
    cam.position.copy(c.pos);
    let lx = c.look.x, ly = c.look.y;
    if (this.mode === 'title') {
      // медленный облёт и наезд: кадр «как постер»
      const a = Math.sin(time * 0.11) * 0.36;
      const r = 11.2 - 1.3 * (0.5 - 0.5 * Math.cos(Math.min(this.modeTime, 60) * 0.09));
      const orbit = new THREE.Vector3(Math.sin(a) * (r + 2.5), 1.2 + Math.sin(time * 0.07) * 0.3, Math.cos(a) * (r + 2.5) - 2.5);
      cam.position.lerp(orbit, k);
    } else if (this.mode === 'menu') {
      cam.position.x += Math.sin(time * 0.13) * 0.4 * k;
      cam.position.y += Math.sin(time * 0.1 + 1) * 0.12 * k;
    } else if (this.mode === 'play') {
      // Дуга вдоль авансцены. Центр кадра держится на барабанах,
      // поэтому при движении камеры виден параллакс передних мониторов.
      const arc = Math.sin(time * 0.19) * (0.085 + 0.045 * energy) * k;
      const radius = 13 - (0.4 * Math.sin(time * 0.32) + 0.24 * energy + 0.055 * thump) * k;
      cam.position.x += Math.sin(arc) * radius;
      cam.position.z += Math.cos(arc) * radius - 13;
      cam.position.y += Math.sin(time * 0.27) * 0.125 * k;
    } else if (this.mode === 'result') {
      cam.position.x += Math.sin(time * 0.17) * 0.35 * k;
      cam.position.z -= (0.5 - 0.5 * Math.cos(Math.min(this.modeTime, 30) * 0.1)) * 0.5 * k;
    }
    // «дыхание»
    const breath = this.mode === 'play' ? 1 : 0.6;
    cam.position.x += Math.sin(time * 0.23) * 0.07 * breath;
    cam.position.y += Math.sin(time * 0.31 + 0.7) * 0.035 * breath;
    lx += Math.sin(time * 0.19 + 2) * 0.05 * breath;
    ly += Math.sin(time * 0.27) * 0.03 * breath;
    cam.fov = c.fov;
    cam.aspect = this.aspect;
    // на узком экране сцена не должна обрезаться по бокам
    if (this.aspect < 1.6) cam.fov = c.fov * Math.min(1.56, 1.6 / this.aspect);
    cam.lookAt(lx, ly, c.look.z);
    // тряска: 1–2 px экрана → крошечный поворот
    if (this.shake > 0.01) {
      const px = (cam.fov * Math.PI / 180) / this.height;
      cam.rotateX((Math.random() - 0.5) * 2 * this.shake * px);
      cam.rotateY((Math.random() - 0.5) * 2 * this.shake * px);
      this.shake *= Math.exp(-dt * 9);
    }
    cam.updateProjectionMatrix();
    // сдвиг объектива
    const e = cam.projectionMatrix.elements;
    e[8] = -c.shiftX;
    e[9] = -c.shiftY;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    cam.updateMatrixWorld();
  }
}

function clonePose(p: Pose): Pose { return { pos: p.pos.clone(), look: p.look.clone(), fov: p.fov, shiftX: p.shiftX, shiftY: p.shiftY }; }
