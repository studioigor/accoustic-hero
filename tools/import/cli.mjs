#!/usr/bin/env node
// npm run import-song -- songs/<slug> [--force] [--no-midi] [--all] [параметры чистки]
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { PARAM_DEFS, paramByFlag } from './params.mjs';
import { importSong } from './import-song.mjs';

const HELP = `Импорт песни в Acoustic Hero

  npm run import-song -- songs/<slug>      путь к папке или её имя внутри songs/
  npm run import-song -- --all             все песни из songs/ с исходными дорожками

  --force       перезаписать chart.json (без флага готовый чарт не трогаем: его могли править руками)
  --no-midi     не читать guitar.mid, распознать ноты из guitar.wav (Basic Pitch)
  --no-bp       не запускать Basic Pitch для сверки (ноты только из guitar.mid)
  --skip-audio  не пересобирать ogg (только чарт и отчёт)

Параметры чистки (попадают в отчёт):
${Object.values(PARAM_DEFS).map((d) => `  ${(d.flag + ' <число>').padEnd(26)} ${d.about} (сейчас ${d.value})`).join('\n')}
`;

const args = process.argv.slice(2);
const opts = { params: {} };
const targets = [];
let all = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') { console.log(HELP); process.exit(0); }
  else if (a === '--force') opts.force = true;
  else if (a === '--no-midi') opts.noMidi = true;
  else if (a === '--no-bp') opts.noBp = true;
  else if (a === '--skip-audio') opts.skipAudio = true;
  else if (a === '--all') all = true;
  else if (a.startsWith('--')) {
    const [flag, inline] = a.split('=');
    const key = paramByFlag(flag);
    if (!key) { console.error(`Не знаю флаг ${flag}. Список: npm run import-song -- --help`); process.exit(2); }
    const v = Number(inline ?? args[++i]);
    if (!Number.isFinite(v)) { console.error(`Флагу ${flag} нужно число, например ${flag} ${PARAM_DEFS[key].value}`); process.exit(2); }
    opts.params[key] = v;
  } else targets.push(a);
}

const SONGS = resolve(import.meta.dirname, '../../songs');
const isSong = (d) => existsSync(d) && statSync(d).isDirectory();
function findSong(arg) {
  const tries = [resolve(arg), join(SONGS, arg)];
  return tries.find(isSong) ?? null;
}
let dirs = [];
if (all) {
  dirs = readdirSync(SONGS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !/^[._]/.test(d.name) && isSong(join(SONGS, d.name, 'stems')))
    .map((d) => join(SONGS, d.name));
}
for (const t of targets) {
  const d = findSong(t);
  if (!d) { console.error(`Не нашёл папку песни «${t}». Искал: ${resolve(t)} и ${join(SONGS, t)}`); process.exit(2); }
  dirs.push(d);
}
if (!dirs.length) { console.log(all ? 'Нет исходных дорожек в songs/<slug>/stems/' : HELP); process.exit(all ? 0 : 2); }


let failed = 0;
for (const dir of new Set(dirs)) {
  console.log(`\n${basename(dir)}`);
  const t0 = Date.now();
  try {
    const flags = args.filter((arg, i) => (arg.startsWith('--') && arg !== '--all') || (i > 0 && paramByFlag(args[i - 1])));
    const command = ['npm run import-song --', 'songs/' + basename(dir), ...flags].join(' ');
    await importSong(dir, { ...opts, command });
    console.log(`  готово за ${((Date.now() - t0) / 1000).toFixed(1)} с`);
  } catch (e) {
    failed++;
    console.error(`  ОШИБКА: ${e.message}`);
    if (process.env.AH_DEBUG) console.error(e.stack);
  }
}
process.exit(failed ? 1 : 0);
