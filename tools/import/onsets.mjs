// Шаг 4 импорта, вторая половина: время каждого события уточняется по атакам в guitar.wav.
//
// Как ищем атаку (офлайн-родственник src/audio/onset.ts — та же идея, но без спешки реального времени):
//   две полосы — «щелчок» (верх спектра: каждый новый щипок там виден даже поверх звенящего аккорда) и «вся»;
//   в каждой — огибающая энергии с шагом 32 отсчёта (0,7 мс); «рост» = энергия последних 3 мс против максимума
//   за 25 мс до этого. Атака — самый большой рост рядом с ожидаемым временем. Момент атаки — где огибающая
//   поднялась до 10 % пика этой атаки (то же определение, что у детектора игры: чарт и судья меряют одно и то же).

export const ONSET_DEFAULTS = {
  step: 32,
  fastMs: 3,
  refMs: 25,
  gapMs: 2,
  peakMs: 6,
  startFraction: 0.1,
  /** Меньше такого роста (дБ) атакой не считаем. */
  minRiseDb: 6,
  /** Тише этого (RMS) — тишина. */
  floorRms: 0.0007,
  // «спектральный поток» — для ударов боя поверх ещё звенящего аккорда (громкость почти не меняется, зато растут верхи)
  fluxWin: 1024,
  fluxHop: 128,
  fluxLoHz: 3000,
  fluxHiHz: 8000,
  fluxLagMs: 23,
  fluxRefMs: 23,
  /** Средний рост по полосе, дБ: меньше — не удар. */
  minFlux: 0.3,
  /** На сколько мс точка «поток дорос до половины пика» запаздывает от начала удара. */
  fluxDelayMs: 0,
};

/** Быстрое преобразование Фурье на месте (длина — степень двойки). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const a = re[i]; re[i] = re[j]; re[j] = a; const b = im[i]; im[i] = im[j]; im[j] = b; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** Спектральный поток: средний рост спектра (дБ) в полосе верхов против недавнего прошлого, по кадрам с шагом fluxHop. */
function spectralFlux(x, sr, o) {
  const N = o.fluxWin, hop = o.fluxHop;
  const frames = Math.max(0, Math.floor((x.length - N) / hop) + 1);
  const b0 = Math.max(1, Math.round(o.fluxLoHz * N / sr)), b1 = Math.min(N / 2 - 1, Math.round(o.fluxHiHz * N / sr));
  const nb = b1 - b0 + 1;
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  const db = new Float32Array(frames * nb);
  const re = new Float64Array(N), im = new Float64Array(N);
  const floor = 3e-4 * N / 4; // амплитуда −70 дБ в единицах спектра
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) { re[i] = x[f * hop + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let b = 0; b < nb; b++) db[f * nb + b] = 20 * Math.log10(Math.max(floor, Math.hypot(re[b0 + b], im[b0 + b])));
  }
  const lag = Math.max(1, Math.round(o.fluxLagMs / 1000 * sr / hop)), ref = Math.max(1, Math.round(o.fluxRefMs / 1000 * sr / hop));
  const flux = new Float32Array(frames);
  for (let f = lag; f < frames; f++) {
    let sum = 0;
    for (let b = 0; b < nb; b++) {
      let past = -Infinity;
      for (let g = Math.max(0, f - lag - ref); g <= f - lag; g++) { const v = db[g * nb + b]; if (v > past) past = v; }
      const d = db[f * nb + b] - past;
      if (d > 0) sum += d;
    }
    flux[f] = sum / nb;
  }
  // время кадра — его середина
  return { flux, hop, t0: N / 2 / sr, dt: hop / sr };
}

/** Огибающие для поиска атак. x — моно, sr — частота. Считается один раз на песню. */
export function onsetEnvelopes(x, sr, opts = {}) {
  const o = { ...ONSET_DEFAULTS, ...opts };
  const step = o.step, n = Math.floor(x.length / step);
  const fast = Math.max(1, Math.round(o.fastMs / 1000 * sr / step));
  const ref = Math.max(1, Math.round(o.refMs / 1000 * sr / step));
  const gap = Math.max(0, Math.round(o.gapMs / 1000 * sr / step));
  // полоса «щелчок»: вторая разность — грубый фильтр верхов (подъём 12 дБ на октаву)
  const bands = [new Float64Array(n), new Float64Array(n)];
  let p1 = 0, p2 = 0;
  for (let k = 0; k < n; k++) {
    let eAll = 0, eHi = 0;
    for (let i = k * step; i < (k + 1) * step; i++) {
      const v = x[i];
      const d = v - 2 * p1 + p2;
      p2 = p1; p1 = v;
      eAll += v * v; eHi += d * d;
    }
    bands[0][k] = eHi / step; bands[1][k] = eAll / step;
  }
  const floor = o.floorRms * o.floorRms;
  // энергия «сейчас» (скользящее среднее за fast шагов) и рост против максимума за ref шагов до этого
  const out = bands.map((e, bi) => {
    const now = new Float64Array(n), rise = new Float32Array(n);
    let acc = 0;
    for (let k = 0; k < n; k++) { acc += e[k]; if (k >= fast) acc -= e[k - fast]; now[k] = acc / fast; }
    const fl = bi === 0 ? floor * 0.01 : floor;
    // максимум в окне [k-gap-fast-ref, k-gap-fast] — монотонной очередью
    const q = new Int32Array(n); let qh = 0, qt = 0;
    for (let k = 0; k < n; k++) {
      const j = k - gap - fast; // правый край опорного окна
      if (j >= 0) {
        while (qt > qh && now[q[qt - 1]] <= now[j]) qt--;
        q[qt++] = j;
        while (q[qh] < j - ref) qh++;
        const base = Math.max(now[q[qh]], fl);
        rise[k] = now[k] > fl ? 10 * Math.log10(now[k] / base) : 0;
      }
    }
    return { now, rise };
  });
  return { sr, step, n, bands: out, opts: o, dt: step / sr, flux: spectralFlux(x, sr, o) };
}

/** Точное время атаки вокруг шага k полосы b: где огибающая поднялась до startFraction пика этой атаки. */
function attackStart(env, b, k0) {
  const { dt, n, bands, opts } = env;
  const { now } = bands[b];
  // пик этой атаки — в ближайшие peakMs после самого крутого места
  const kp1 = Math.min(n - 1, k0 + Math.round(opts.peakMs / 1000 / dt));
  let kp = k0;
  for (let k = k0; k <= kp1; k++) if (now[k] > now[kp]) kp = k;
  // фон перед атакой
  const kb = Math.max(0, k0 - Math.round((opts.fastMs + opts.gapMs) / 1000 / dt) - 1);
  let base = Infinity;
  for (let k = Math.max(0, kb - Math.round(0.01 / dt)); k <= kb; k++) base = Math.min(base, now[k]);
  // идём назад от пика до уровня «10 % пика» (но не ниже фона)
  const level = Math.max(now[kp] * opts.startFraction, base * 1.5);
  let k = kp;
  const kMin = Math.max(0, k0 - Math.round(0.03 / dt));
  while (k > kMin && now[k - 1] >= level) k--;
  let frac = 0;
  if (k > 0 && now[k] > now[k - 1] && now[k - 1] < level) frac = (now[k] - level) / (now[k] - now[k - 1]);
  // шаг k покрывает отсчёты [k·step, (k+1)·step): «время» значения — правый край
  return (k + 1 - frac) * dt;
}

/** Самый большой рост громкости в окне: { k, b, r, score } или null. */
function bestRise(env, from, to, prefer, minRise) {
  const { dt, n, bands } = env;
  const k0 = Math.max(0, Math.floor(from / dt)), k1 = Math.min(n - 1, Math.ceil(to / dt));
  let best = null;
  for (let b = 0; b < bands.length; b++) {
    const { rise } = bands[b];
    for (let k = k0; k <= k1; k++) {
      const r = rise[k];
      if (r < minRise) continue;
      // лёгкий штраф за расстояние: 1 дБ за каждые 25 мс от ожидаемого времени
      const score = r - Math.abs(k * dt - prefer) / 0.025;
      if (!best || score > best.score) best = { score, k, b, r };
    }
  }
  return best;
}

/**
 * Самая сильная атака в окне [from, to] секунд. Возвращает { t, riseDb, flux, soft } или null.
 * prefer — ожидаемое время: из одинаково сильных выбирается ближняя к нему.
 * Сначала ищем скачок громкости (щипок, удар из тишины). Нет скачка — ищем рост спектра (удар боя поверх
 * звенящего аккорда) и уже рядом с ним уточняем время по самому заметному, пусть и маленькому, росту громкости.
 */
export function findOnset(env, from, to, prefer = (from + to) / 2) {
  const { opts } = env;
  const strong = bestRise(env, from, to, prefer, opts.minRiseDb);
  if (strong) return { t: attackStart(env, strong.b, strong.k), riseDb: strong.r, flux: 0, soft: false };
  // рост спектра: пик потока приходит на ~20 мс позже удара, поэтому смотрим чуть дальше окна
  const fx = env.flux;
  const f0 = Math.max(1, Math.floor((from - fx.t0) / fx.dt)), f1 = Math.min(fx.flux.length - 2, Math.ceil((to + 0.03 - fx.t0) / fx.dt));
  let pk = null;
  for (let f = f0; f <= f1; f++) {
    const v = fx.flux[f];
    if (v < opts.minFlux || v < fx.flux[f - 1] || v < fx.flux[f + 1]) continue;
    const score = v - Math.abs(fx.t0 + f * fx.dt - 0.02 - prefer) / 0.025;
    if (!pk || score > pk.score) pk = { f, v, score };
  }
  if (!pk) return null;
  // точка, где поток дорос до половины пика
  let fh = pk.f;
  while (fh > 1 && fh > pk.f - 12 && fx.flux[fh - 1] >= pk.v / 2) fh--;
  const frac = fx.flux[fh] > fx.flux[fh - 1] ? (fx.flux[fh] - pk.v / 2) / (fx.flux[fh] - fx.flux[fh - 1]) : 0;
  const coarse = fx.t0 + (fh - frac) * fx.dt - opts.fluxDelayMs / 1000;
  const fine = bestRise(env, Math.max(from, coarse - 0.015), Math.min(to, coarse + 0.015), coarse, 2);
  if (fine) return { t: attackStart(env, fine.b, fine.k), riseDb: fine.r, flux: pk.v, soft: false };
  return { t: Math.min(to, Math.max(from, coarse)), riseDb: 0, flux: pk.v, soft: true };
}

/**
 * Общий сдвиг списка времён относительно записи: при каком сдвиге времена лучше всего ложатся на атаки.
 * Возвращает { shift (сек, прибавить к временам), gain (во сколько раз совпадение лучше, чем без сдвига) }.
 */
export function estimateShift(env, times, maxShift = 0.5) {
  const { dt, n, bands } = env;
  // «сила атаки» по шагам: рост в лучшей полосе, слегка размытый (±6 мс)
  const s = new Float32Array(n);
  for (let k = 0; k < n; k++) s[k] = Math.max(0, bands[0].rise[k], bands[1].rise[k]);
  const blur = Math.round(0.006 / dt);
  const sm = new Float32Array(n);
  let acc = 0;
  for (let k = 0; k < n + blur; k++) {
    if (k < n) acc += s[k];
    if (k - 2 * blur - 1 >= 0) acc -= s[k - 2 * blur - 1];
    if (k - blur >= 0 && k - blur < n) sm[k - blur] = acc / (2 * blur + 1);
  }
  const score = (shift) => {
    let v = 0;
    for (const t of times) { const k = Math.round((t + shift) / dt); if (k >= 0 && k < n) v += sm[k]; }
    return v;
  };
  const stepSec = 0.002;
  let best = { shift: 0, v: -1 };
  for (let sh = -maxShift; sh <= maxShift + 1e-9; sh += stepSec) {
    const v = score(sh);
    if (v > best.v) best = { shift: sh, v };
  }
  const zero = score(0);
  return { shift: Math.round(best.shift * 1000) / 1000, gain: zero > 0 ? best.v / zero : Infinity, score: best.v / Math.max(1, times.length) };
}

/**
 * Уточнение времён событий. events: [{ t }] по порядку. window — как далеко искать (сек).
 * Окно поиска не заходит дальше середины расстояния до соседа — чтобы не забрать чужую атаку.
 * Возвращает по событию { t (уточнённое или прежнее), found, riseDb, moved (сек) }.
 */
export function refineTimes(env, events, window = 0.07) {
  return events.map((e, i) => {
    const prev = i > 0 ? events[i - 1].t : -Infinity, next = i + 1 < events.length ? events[i + 1].t : Infinity;
    const from = Math.max(e.t - window, e.t - (e.t - prev) * 0.5), to = Math.min(e.t + window, e.t + (next - e.t) * 0.5);
    const on = findOnset(env, from, to, e.t);
    if (!on) return { t: e.t, found: false, soft: false, riseDb: 0, flux: 0, moved: 0 };
    return { t: on.t, found: true, soft: on.soft, riseDb: on.riseDb, flux: on.flux, moved: on.t - e.t };
  });
}

/**
 * Заметные атаки записи: времена (сек) скачков громкости не меньше minRiseDb, не ближе minGap друг к другу.
 * Нужны, чтобы сравнить две версии одного звука (обычную и замедленную), не зная нот.
 */
export function strongOnsets(env, minRiseDb = 12, minGap = 0.15) {
  const { dt, n, bands } = env;
  const out = [];
  let k = 0;
  while (k < n) {
    let b = -1;
    for (let i = 0; i < bands.length; i++) if (bands[i].rise[k] >= minRiseDb && (b < 0 || bands[i].rise[k] > bands[b].rise[k])) b = i;
    if (b < 0) { k++; continue; }
    // самое крутое место этой атаки — в ближайшие 20 мс
    let kb = k;
    const k1 = Math.min(n - 1, k + Math.round(0.02 / dt));
    for (let i = k; i <= k1; i++) if (bands[b].rise[i] > bands[b].rise[kb]) kb = i;
    out.push(attackStart(env, b, kb));
    k = kb + Math.round(minGap / dt);
  }
  return out;
}

/**
 * Насколько атаки в замедленной версии (slow) стоят не там, где должны: должны быть на t / speed.
 * ffmpeg atempo растягивает звук кусками и размазывает атаки — они уезжают раньше на 10–20 мс.
 * Возвращает { biasMs (медиана; минус — раньше, чем надо), spreadMs (половина разброса между 10-м и 90-м процентилем), used }.
 */
export function tempoBias(envOrig, envSlow, speed) {
  const d = [];
  for (const t of strongOnsets(envOrig)) {
    const want = t / speed;
    const on = findOnset(envSlow, want - 0.08, want + 0.08, want);
    if (on && !on.soft) d.push((on.t - want) * 1000);
  }
  if (d.length < 8) return { biasMs: 0, spreadMs: 0, used: d.length };
  d.sort((a, b) => a - b);
  return { biasMs: d[d.length >> 1], spreadMs: (d[Math.floor(d.length * 0.9)] - d[Math.floor(d.length * 0.1)]) / 2, used: d.length };
}
