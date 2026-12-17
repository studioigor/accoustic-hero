import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

// https://itch.io/docs/creators/html5#zip-file-requirements
const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'dist');
const out = join(root, 'itch');
const files = [];
let bytes = 0;
for (const name of readdirSync(dist, { recursive: true }).sort()) {
  const entry = lstatSync(join(dist, name));
  if (entry.isDirectory()) continue;
  if (!entry.isFile() || name.length > 240 || /[\r\n]/.test(name) || entry.size > 200_000_000) {
    throw new Error(`Проверь путь, тип и размер файла ${name}`);
  }
  files.push(name);
  bytes += entry.size;
}
if (!files.includes('index.html') || files.length > 1000 || bytes > 500_000_000) {
  throw new Error(`Проверь index.html и лимиты itch.io. В сборке ${files.length} файлов, ${bytes} байт.`);
}

// Создаём новый ZIP, чтобы в нём не остались файлы предыдущей версии.
mkdirSync(out, { recursive: true });
const temp = mkdtempSync(join(out, '.pack-'));
const archive = 'acoustic-hero-web.zip';
try {
  const path = join(temp, archive);
  execFileSync('zip', ['-q', '-X', '-1', path, '-@'], { cwd: dist, input: files.join('\n') + '\n' });
  execFileSync('unzip', ['-tq', path]);
  renameSync(path, join(out, archive));
  console.log(`itch/${archive} · ${files.length} файлов · ${(bytes / 1e6).toFixed(1)} МБ после распаковки`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
