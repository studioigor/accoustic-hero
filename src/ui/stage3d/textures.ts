// Процедурные текстуры сцены: всё рисуется на canvas при старте, ни одного скачанного файла.
import * as THREE from 'three';

/** Маленький генератор случайных чисел с зерном — сцена каждый раз одинаковая. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, g: c.getContext('2d')! };
}

function tex(c: HTMLCanvasElement, opts: { srgb?: boolean; repeat?: boolean; aniso?: number } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  if (opts.repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.anisotropy = opts.aniso ?? 4;
  t.needsUpdate = true;
  return t;
}

/** Бесшовный шум 256×256: в каналах R, G, B три разных «облака» (сумма октав). Им пользуются дым, лучи и пол. */
export function makeNoiseTexture(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  for (let ch = 0; ch < 3; ch++) {
    const rand = rng(1234 + ch * 977);
    const acc = new Float32Array(size * size);
    let amp = 0.5, total = 0;
    for (let period = 4; period <= 64; period *= 2) {
      const lattice = new Float32Array(period * period);
      for (let i = 0; i < lattice.length; i++) lattice[i] = rand();
      for (let y = 0; y < size; y++) {
        const fy = (y / size) * period, y0 = Math.floor(fy), ty = smooth(fy - y0), y1 = (y0 + 1) % period;
        for (let x = 0; x < size; x++) {
          const fx = (x / size) * period, x0 = Math.floor(fx), tx = smooth(fx - x0), x1 = (x0 + 1) % period;
          const a = lattice[y0 * period + x0], b = lattice[y0 * period + x1], c = lattice[y1 * period + x0], d = lattice[y1 * period + x1];
          acc[y * size + x] += amp * (a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty);
        }
      }
      total += amp; amp *= 0.5;
    }
    for (let i = 0; i < acc.length; i++) data[i * 4 + ch] = Math.max(0, Math.min(255, Math.round((acc[i] / total) * 255)));
  }
  for (let i = 0; i < size * size; i++) data[i * 4 + 3] = 255;
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Ковёр на сцене: «персидский» узор в винных тонах. */
export function makeRugTexture(): THREE.CanvasTexture {
  const W = 1024, H = 512;
  const { c, g } = canvas(W, H);
  const rand = rng(77);
  g.fillStyle = '#4d1712'; g.fillRect(0, 0, W, H);
  // бахрома по коротким краям
  for (let y = 0; y < H; y += 5) {
    g.fillStyle = rand() > 0.5 ? '#e8c9a8' : '#c9a37e';
    g.fillRect(0, y, 14, 3); g.fillRect(W - 14, y, 14, 3);
  }
  const frame = (inset: number, color: string, lw: number) => {
    g.strokeStyle = color; g.lineWidth = lw;
    g.strokeRect(inset + lw / 2 + 14, inset + lw / 2, W - 28 - inset * 2 - lw, H - inset * 2 - lw);
  };
  frame(0, '#2a0b24', 18);
  frame(18, '#d9a35c', 5);
  frame(23, '#772011', 34);
  frame(57, '#e5b56e', 4);
  frame(61, '#211c20', 10);
  frame(71, '#f0c98a', 3);
  // зубчики по широкой кайме
  for (let x = 46; x < W - 46; x += 28) {
    for (const y of [40, H - 40]) {
      g.fillStyle = '#f2c57c'; g.beginPath(); g.moveTo(x, y - 9); g.lineTo(x + 9, y); g.lineTo(x, y + 9); g.lineTo(x - 9, y); g.closePath(); g.fill();
      g.fillStyle = '#211c20'; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
      g.fillStyle = '#c4406a'; g.beginPath(); g.arc(x + 14, y, 4, 0, 7); g.fill();
    }
  }
  for (let y = 60; y < H - 50; y += 28) {
    for (const x of [54, W - 54]) {
      g.fillStyle = '#f2c57c'; g.beginPath(); g.moveTo(x, y - 9); g.lineTo(x + 9, y); g.lineTo(x, y + 9); g.lineTo(x - 9, y); g.closePath(); g.fill();
      g.fillStyle = '#c4406a'; g.beginPath(); g.arc(x, y + 14, 4, 0, 7); g.fill();
    }
  }
  // поле
  g.save();
  g.beginPath(); g.rect(88, 74, W - 176, H - 148); g.clip();
  g.fillStyle = '#4e1510'; g.fillRect(88, 74, W - 176, H - 148);
  for (let j = 0; j < 9; j++) {
    for (let i = 0; i < 20; i++) {
      const x = 110 + i * 44 + (j % 2) * 22, y = 92 + j * 42;
      g.fillStyle = (i + j) % 3 === 0 ? '#e9b877' : (i + j) % 3 === 1 ? '#211c20' : '#76342a';
      g.beginPath(); g.moveTo(x, y - 12); g.lineTo(x + 10, y); g.lineTo(x, y + 12); g.lineTo(x - 10, y); g.closePath(); g.fill();
      g.fillStyle = '#4d1712'; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
    }
  }
  // центральный медальон
  const cx = W / 2, cy = H / 2;
  const diamond = (rx: number, ry: number, color: string) => { g.fillStyle = color; g.beginPath(); g.moveTo(cx, cy - ry); g.lineTo(cx + rx, cy); g.lineTo(cx, cy + ry); g.lineTo(cx - rx, cy); g.closePath(); g.fill(); };
  diamond(230, 150, '#2a0b24'); diamond(214, 138, '#e5b56e'); diamond(206, 131, '#772011'); diamond(150, 96, '#211c20'); diamond(138, 86, '#76342a'); diamond(86, 54, '#f0c98a'); diamond(70, 42, '#4d1712');
  g.fillStyle = '#f2c57c'; g.beginPath(); g.arc(cx, cy, 14, 0, 7); g.fill();
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    g.fillStyle = '#f2c57c'; g.beginPath(); g.arc(cx + Math.cos(a) * 112, cy + Math.sin(a) * 70, 5, 0, 7); g.fill();
  }
  g.restore();
  // ворс: мелкая пестрота, чтобы ковёр не был плоской заливкой
  const img = g.getImageData(0, 0, W, H);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (rand() - 0.5) * 34;
    img.data[i] += n; img.data[i + 1] += n * 0.8; img.data[i + 2] += n * 0.9;
  }
  g.putImageData(img, 0, 0);
  // Тень от стоящей на краю ковра гитары.
  g.save(); g.translate(W*.945,H*.715); g.scale(W*.136,H*.213);
  const ao=g.createRadialGradient(0,0,.04,0,0,1);
  ao.addColorStop(0,'#030203e0'); ao.addColorStop(.5,'#0705039c'); ao.addColorStop(1,'#08060200');
  g.fillStyle=ao; g.fillRect(-1,-1,2,2); g.restore();
  return tex(c, { aniso: 8 });
}

/** Четыре динамика под полупрозрачной тканью гитарного кабинета. */
export function makeGrilleTexture(): THREE.CanvasTexture {
  const W = 512, H = 672;
  const { c, g } = canvas(W,H);
  const rand = rng(5);
  g.fillStyle = '#242329'; g.fillRect(0,0,W,H);
  for (const x of [133,379]) for (const y of [202,470]) {
    const cone = g.createRadialGradient(x, y-6, 0, x, y, 120);
    for (const [v,col] of [
      [0,'#706452'], [.25,'#282426'], [.31,'#171419'], [.335,'#383637'],
      [.65,'#494142'], [.79,'#4e4846'], [.82,'#1a191d'], [.89,'#515054'],
      [.925,'#181517'], [.952,'#b39b77'], [.98,'#463e39'], [1,'#100e12'],
    ] as const) cone.addColorStop(v,col);
    g.fillStyle = cone;
    g.beginPath(); g.arc(x,y,120,0,Math.PI*2); g.fill();
    for (let i=0; i<8; i++) {
      const a=i*Math.PI/4;
      g.fillStyle='#262326';
      g.beginPath(); g.arc(x+114*Math.cos(a),y+114*Math.sin(a),4,0,Math.PI*2); g.fill();
    }
  }
  for (let x=0; x<W; x+=5) {
    g.fillStyle = 'rgba(215,189,144,' + (.1+rand()*.2) + ')';
    g.fillRect(x,0,1.8,H);
  }
  for (let y=0; y<H; y+=4) {
    g.fillStyle = 'rgba(10,10,10,' + (.25+rand()*.25) + ')';
    g.fillRect(0,y,W,1.25);
  }
  g.textAlign='center';
  g.fillStyle='#e5d3a7';
  g.font='italic 900 31px system-ui, sans-serif';
  g.fillText('ACOUSTIC',W/2,53);
  return tex(c);
}

/** Сосновая дека. Тёмный лак у обечаек плавно уходит в светлый мёд. */
export function makeSoundboardTexture(): THREE.CanvasTexture {
  const W = 384, H = 512;
  const { c, g } = canvas(W,H);
  const rand = rng(113);
  g.save();
  g.scale(1,1.36);
  const stain = g.createRadialGradient(192,214,10,192,204,200);
  stain.addColorStop(0,'#ffedaf'); stain.addColorStop(.37,'#ffbf60');
  stain.addColorStop(.72,'#ba4915'); stain.addColorStop(.89,'#6b1608');
  stain.addColorStop(1,'#230d0b');
  g.fillStyle = stain; g.fillRect(0,0,W,H);
  g.restore();
  for (let i=0; i<500; i++) {
    g.fillStyle = 'rgba(42, 18, 11,' + rand()*.13 + ')';
    g.fillRect(rand()*W,-5,rand()*2, H+10);
  }
  // Перламутровая розетка и тёмная накладка для медиатора.
  g.fillStyle = '#2d0e09';
  g.beginPath(); g.moveTo(265,138);
  g.bezierCurveTo(243,228,216,219,222,261);
  g.bezierCurveTo(226,282,281,284,290,251);
  g.bezierCurveTo(299,216,290,174,265,138);
  g.fill();
  for (const [r,lw,col] of [[68,12,'#261009'],[70,4,'#ffe3ab'],[64,2,'#f2ce95']] as const) {
    g.strokeStyle=col; g.lineWidth=lw;
    g.beginPath(); g.arc(W/2,170,r,0,Math.PI*2); g.stroke();
  }
  return tex(c);
}

/** Металлическая сетка монитора: тёмная перфорация. */
export function makeMeshGrilleTexture(): THREE.CanvasTexture {
  const S = 128;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#23202c'; g.fillRect(0, 0, S, S);
  for (let y = 0; y < S; y += 8) for (let x = 0; x < S; x += 8) {
    g.fillStyle = '#07060b';
    g.beginPath(); g.arc(x + ((y / 8) % 2 ? 6 : 2), y + 4, 2.4, 0, 7); g.fill();
  }
  return tex(c, { repeat: true });
}

/** Пластик бочки: кремовый круг с логотипом и чёрным отверстием для микрофона. */
export function makeBassHeadTexture(): THREE.CanvasTexture {
  const S = 512;
  const { c, g } = canvas(S, S);
  const cx = S / 2, cy = S / 2;
  g.fillStyle = '#17121f'; g.fillRect(0, 0, S, S);
  const rg = g.createRadialGradient(cx, cy - 30, 20, cx, cy, 250);
  rg.addColorStop(0, '#fff6e6'); rg.addColorStop(0.7, '#f1dfc6'); rg.addColorStop(1, '#cdb497');
  g.fillStyle = rg; g.beginPath(); g.arc(cx, cy, 248, 0, 7); g.fill();
  g.strokeStyle = '#100f0f'; g.lineWidth = 7; g.beginPath(); g.arc(cx, cy, 196, 0, 7); g.stroke();
  g.strokeStyle = '#b3472c'; g.lineWidth = 3; g.beginPath(); g.arc(cx, cy, 184, 0, 7); g.stroke();
  // надпись по кругу
  const text = 'ACOUSTIC HERO  ★  ACOUSTIC HERO  ★  ';
  g.fillStyle = '#100f0f'; g.font = '800 34px Rubik, Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 0; i < text.length; i++) {
    const a = -Math.PI / 2 + (i / text.length) * Math.PI * 2;
    g.save(); g.translate(cx + Math.cos(a) * 222, cy + Math.sin(a) * 222); g.rotate(a + Math.PI / 2); g.fillText(text[i], 0, 0); g.restore();
  }
  // знак в центре: медиатор с молнией
  g.fillStyle = '#100f0f';
  g.beginPath(); g.moveTo(cx, cy + 120); g.bezierCurveTo(cx - 150, cy - 10, cx - 110, cy - 130, cx, cy - 130); g.bezierCurveTo(cx + 110, cy - 130, cx + 150, cy - 10, cx, cy + 120); g.fill();
  g.fillStyle = '#ffc93d';
  g.beginPath(); g.moveTo(cx + 22, cy - 100); g.lineTo(cx - 44, cy + 2); g.lineTo(cx - 6, cy + 2); g.lineTo(cx - 24, cy + 84); g.lineTo(cx + 46, cy - 26); g.lineTo(cx + 6, cy - 26); g.closePath(); g.fill();
  // отверстие
  g.fillStyle = '#08060c'; g.beginPath(); g.arc(cx + 128, cy + 118, 40, 0, 7); g.fill();
  g.strokeStyle = '#3a3340'; g.lineWidth = 5; g.beginPath(); g.arc(cx + 128, cy + 118, 40, 0, 7); g.stroke();
  return tex(c, { aniso: 8 });
}

/** Лицо «головы» усилителя: окно с лампами сверху, панель ручек снизу. Возвращает цвет и карту свечения. */
export function makeAmpHeadTextures(): { map: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
  const W = 512, H = 192;
  const a = canvas(W, H), b = canvas(W, H);
  const g = a.g, e = b.g;
  g.fillStyle = '#16131c'; g.fillRect(0, 0, W, H);
  e.fillStyle = '#000'; e.fillRect(0, 0, W, H);
  // окно с лампами
  g.fillStyle = '#0a0709'; g.fillRect(96, 22, 320, 92);
  g.strokeStyle = '#5c5360'; g.lineWidth = 4; g.strokeRect(96, 22, 320, 92);
  const warm = e.createLinearGradient(0, 22, 0, 114);
  warm.addColorStop(0, '#3a1203'); warm.addColorStop(1, '#7a2c06');
  e.fillStyle = warm; e.fillRect(98, 24, 316, 88);
  for (let i = 0; i < 4; i++) {
    const x = 150 + i * 71;
    for (const ctx of [g, e]) {
      const tube = ctx.createLinearGradient(x - 16, 0, x + 16, 0);
      tube.addColorStop(0, '#b3430a'); tube.addColorStop(0.5, '#ffd9a0'); tube.addColorStop(1, '#b3430a');
      ctx.fillStyle = tube;
      ctx.beginPath(); ctx.roundRect(x - 14, 34, 28, 76, 13); ctx.fill();
      ctx.fillStyle = '#fff3d6';
      ctx.beginPath(); ctx.roundRect(x - 5, 46, 10, 56, 5); ctx.fill();
    }
  }
  // решётка поверх ламп
  g.strokeStyle = 'rgba(8,6,10,0.85)'; g.lineWidth = 3;
  e.strokeStyle = 'rgba(0,0,0,0.75)'; e.lineWidth = 3;
  for (let x = 104; x < 416; x += 13) { g.beginPath(); g.moveTo(x, 24); g.lineTo(x, 112); g.stroke(); e.beginPath(); e.moveTo(x, 24); e.lineTo(x, 112); e.stroke(); }
  // панель ручек
  const strip = g.createLinearGradient(0, 128, 0, 176);
  strip.addColorStop(0, '#d7c08a'); strip.addColorStop(1, '#9c8554');
  g.fillStyle = strip; g.fillRect(28, 130, W - 56, 44);
  for (let i = 0; i < 9; i++) {
    const x = 70 + i * 44;
    g.fillStyle = '#15121a'; g.beginPath(); g.arc(x, 152, 13, 0, 7); g.fill();
    g.strokeStyle = '#efe6cf'; g.lineWidth = 3; g.beginPath(); g.moveTo(x, 152); g.lineTo(x + Math.cos(i * 1.9) * 11, 152 + Math.sin(i * 1.9) * 11); g.stroke();
  }
  // лампочка питания
  g.fillStyle = '#ff5a3c'; g.beginPath(); g.arc(W - 62, 152, 8, 0, 7); g.fill();
  e.fillStyle = '#ff5a3c'; e.beginPath(); e.arc(W - 62, 152, 8, 0, 7); e.fill();
  // кант
  g.strokeStyle = '#efe2c2'; g.lineWidth = 3; g.strokeRect(10, 8, W - 20, H - 16);
  return { map: tex(a.c), emissive: tex(b.c) };
}

/** Панель кейса: тёмный ламинат с потёртостями и трафаретной надписью. */
export function makeCaseTexture(): THREE.CanvasTexture {
  const S = 512;
  const { c, g } = canvas(S, S);
  const rand = rng(31);
  g.fillStyle = '#272529'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = `rgba(${150 + rand() * 80},${130 + rand() * 80},${190 + rand() * 60},${rand() * 0.07})`;
    g.fillRect(rand() * S, rand() * S, 1 + rand() * 3, 1);
  }
  for (let i = 0; i < 26; i++) {
    g.strokeStyle = `rgba(210,200,235,${0.04 + rand() * 0.08})`; g.lineWidth = 1;
    const x = rand() * S, y = rand() * S;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rand() - 0.5) * 160, y + (rand() - 0.5) * 50); g.stroke();
  }
  g.fillStyle = 'rgba(243,229,190,0.5)'; g.font = '800 44px Rubik, Inter, system-ui, sans-serif'; g.textAlign = 'center';
  g.fillText('ACOUSTIC HERO', S / 2, S / 2 - 6);
  g.font = '700 22px Inter, system-ui, sans-serif'; g.fillStyle = 'rgba(243,229,190,0.34)';
  g.fillText('LIVE  ·  HANDLE WITH CARE', S / 2, S / 2 + 30);
  return tex(c);
}

/** Тарелка. Полированная дорожка, тёмный колокол и хаотичные следы чеканки. */
export function makeCymbalTexture(): THREE.CanvasTexture {
  const S = 512;
  const { c, g } = canvas(S, S);
  const rand = rng(9);
  const cx = S/2;
  for (let r = cx; r > 0; r -= .95) {
    const l = .75 + rand()*.26 + (r>246 ? .13 : 0);
    g.fillStyle = `rgb(${Math.round(243*l)},${Math.round(186*l)},${Math.round(108*l)})`;
    g.beginPath(); g.arc(cx,cx,r,0,Math.PI*2); g.fill();
  }
  for (let i=0; i<3700; i++) {
    const a = rand()*Math.PI*2, r = Math.sqrt(rand())*cx;
    g.fillStyle = rand()>.5 ? '#ffc8793d' : '#38171129';
    g.beginPath(); g.ellipse(cx+r*Math.cos(a), cx+r*Math.sin(a),2+rand()*3,1+rand()*1.5,a,0,Math.PI*2); g.fill();
  }
  g.fillStyle='#481e087a'; g.beginPath(); g.arc(cx,cx,54,0,Math.PI*2); g.fill();
  g.fillStyle='#1b140d'; g.font='italic 900 37px system-ui'; g.textAlign='center'; g.fillText('AH',cx,108);
  g.font='bold 19px system-ui'; g.fillText('B R O N Z E',cx,420);
  return tex(c, {aniso: 8});
}

/** Пятна полировки и риски на стальных трубках и корпусах аппаратуры. */
export function makeWearTexture(): THREE.CanvasTexture {
  const S = 256;
  const { c, g } = canvas(S, S);
  const rand = rng(4013);
  g.fillStyle = '#e0e0e0'; g.fillRect(0,0,S,S);
  for (let i=0; i<5500; i++) {
    const x=rand()*S, y=rand()*S, length=rand()*16;
    g.fillStyle = rand()>.46 ? '#ffffff6a' : '#2222222a';
    g.fillRect(x,y,length,.6);
    if (x+length>S) g.fillRect(x-S,y,length,.6);
  }
  for (let i=0; i<130; i++) {
    const x=rand()*S, y=rand()*S;
    g.strokeStyle='#1616191a'; g.lineWidth=.4+rand();
    g.beginPath(); g.moveTo(x,y); g.lineTo(x+rand()*36-18,y+rand()*16-8); g.stroke();
  }
  return tex(c, {srgb:false,repeat:true});
}

/** Тёмный настил сцены: доски еле заметны, нужны для шероховатости отражений. В R — шероховатость, в G — стыки. */
export function makeFloorDetailTexture(): THREE.CanvasTexture {
  const S = 512;
  const { c, g } = canvas(S, S);
  const rand = rng(404);
  g.fillStyle = 'rgb(120,0,0)'; g.fillRect(0, 0, S, S);
  for (let y = 0; y < S; y += 64) {
    const off = (y / 64) % 2 ? 128 : 0;
    for (let x = -256; x < S; x += 256) {
      const v = 96 + rand() * 60;
      g.fillStyle = `rgb(${v},0,0)`; g.fillRect(x + off, y, 256, 64);
    }
  }
  for (let i = 0; i < 5000; i++) {
    g.fillStyle = `rgba(${rand() > 0.5 ? 255 : 0},0,0,${rand() * 0.12})`;
    g.fillRect(rand() * S, rand() * S, 2 + rand() * 30, 1);
  }
  // потёртости: мутные пятна
  for (let i = 0; i < 40; i++) {
    const x = rand() * S, y = rand() * S, r = 20 + rand() * 60;
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, 'rgba(255,0,0,0.16)'); rg.addColorStop(1, 'rgba(255,0,0,0)');
    g.fillStyle = rg; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = 'rgb(0,255,0)';
  for (let y = 0; y < S; y += 64) {
    g.fillRect(0, y, S, 1.5);
    const off = (y / 64) % 2 ? 128 : 0;
    for (let x = off; x < S; x += 256) g.fillRect(x, y, 1.5, 64);
  }
  return tex(c, { srgb: false, repeat: true, aniso: 8 });
}

/** Картинка окружения для бликов на металле: тёмный зал с цветными «окнами» света (индиго слева, синий справа, тёплый сверху). */
export function makeEnvTexture(): THREE.DataTexture {
  const W = 512, H = 256;
  const { c, g } = canvas(W, H);
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#131016'); bg.addColorStop(0.5, '#172444'); bg.addColorStop(0.62, '#0d0c0f'); bg.addColorStop(1, '#040208');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  const blob = (x: number, y: number, rx: number, ry: number, color: string) => {
    g.save(); g.translate(x, y); g.scale(rx, ry);
    const rg = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    rg.addColorStop(0, color); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg; g.fillRect(-1, -1, 2, 2); g.restore();
  };
  g.globalCompositeOperation = 'lighter';
  // долгота: x = 0…W вокруг сцены; свет рисуем с повтором по шву
  for (const dx of [-W, 0, W]) {
    blob(W * 0.25 + dx, H * 0.34, 90, 60, 'rgba(76,106,255,0.95)');   // индиго слева
    blob(W * 0.75 + dx, H * 0.34, 90, 60, 'rgba(70,170,255,0.95)');   // синий справа
    blob(W * 0.5 + dx, H * 0.2, 120, 46, 'rgba(255,170,90,1)');       // тёплый спереди-сверху
    blob(W * 0.0 + dx, H * 0.3, 110, 50, 'rgba(255,177,85,0.9)');     // тёплый сзади
    blob(W * 0.5 + dx, H * 0.06, 300, 26, 'rgba(250,215,174,0.55)');  // отражение потолка
  }
  // В ярких полосах отражаются фермы и софтбоксы. Их яркость в линейном HDR
  // выше белого, поэтому даже очень узкий хромированный обод ловит блик.
  const { g: lights } = canvas(W,H);
  for (const x of [9,31,125,199,238,275,318,367,399,449,480]) {
    const edge = x < 60 || x > 448;
    lights.fillStyle = edge ? '#ffc776' : x > W*.6 ? '#8ecbff' : '#ffe0bb';
    lights.fillRect(x,edge ? 72 : 87, x%5+2, edge ? 58 : 38);
  }
  lights.fillStyle = '#fff1db';
  for (const y of [22,34,81]) {
    for (const x of [43,130,223,314,409]) lights.fillRect(x, y, 29, y===81 ? 1 : 4);
  }
  lights.fillStyle = '#ffae47';
  for (let x = 3; x < W; x += 13) lights.fillRect(x,132,8,1.5);
  const base = g.getImageData(0,0,W,H).data;
  const hdr = lights.getImageData(0,0,W,H).data;
  const data = new Uint16Array(W*H*4);
  for (let i=0; i<data.length; i++) {
    data[i] = THREE.DataUtils.toHalfFloat(i%4===3 ? 1 : (base[i]/255)**2.2 * .6 + (hdr[i]/255)**2.2 * 12);
  }
  const t = new THREE.DataTexture(data,W,H,THREE.RGBAFormat,THREE.HalfFloatType);
  t.flipY = true;
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.needsUpdate = true;
  return t;
}

/** Шлифовка тарелки идёт по кругу, поэтому блик вытягивается по радиусу. */
export function makeSpinMap(): THREE.DataTexture {
  const n = 128, p = new Uint8Array(n*n*4);
  for (let y=0; y<n; y++) for (let x=0; x<n; x++) {
    const dx=x-.5*(n-1), dy=y-.5*(n-1);
    const k=127/Math.hypot(dx,dy), i=4*(x+n*y);
    p[i]=128+dx*k; p[i+1]=128+dy*k; p[i+2]=255; p[i+3]=255;
  }
  const t = new THREE.DataTexture(p,n,n);
  t.magFilter=t.minFilter=THREE.LinearFilter;
  t.needsUpdate=true;
  return t;
}

/** Рифлёное стекло Френеля. Края темнее, в центре видна спираль лампы. */
export function makeLensTexture(): THREE.CanvasTexture {
  const n=128;
  const {c,g}=canvas(n,n);
  const d=n/2;
  g.fillStyle='#171717'; g.fillRect(0,0,n,n);
  for (let r=d; r>0; r--) {
    const v=r/d;
    const br=(.1+Math.pow(1-v,.58)*.88) * (.86+.14*Math.cos(r*1.53));
    const b=Math.round(br*255);
    g.fillStyle='rgb('+b+','+b+','+b+')';
    g.beginPath(); g.arc(d,d,r,0,Math.PI*2); g.fill();
  }
  g.strokeStyle='#fbfbfb'; g.lineWidth=3;
  g.beginPath(); g.arc(d,d,57,.4,2.1); g.stroke();
  g.beginPath(); g.arc(d,d,49,3.4,5.5); g.stroke();
  g.fillStyle='#fff'; g.beginPath(); g.arc(d,d,13,0,Math.PI*2); g.fill();
  return tex(c);
}
