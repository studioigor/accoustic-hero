// Проверяем ту же статическую сборку, которая будет опубликована.
// Chromium загружает AudioWorklet вне перехвата page.route. Отдаём всю
// сборку с временного localhost в подпапке, как на GitHub Pages.
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { observeAudio, checkMatrix } from './audio-matrix.mjs';

const root = resolve('dist');
const files = await readdir(root, { recursive: true });
assert.deepEqual(files.filter(f => f.endsWith('.html')), ['index.html']);
assert.ok(!files.some(f => /breakdown|studio-|\.(?:mp3|mid|wav)$/i.test(f)));
const { songs: catalog } = JSON.parse(await readFile(resolve(root, 'songs/index.json'), 'utf8'));
const prefix = '/acoustic-hero/';
const contentTypes = {
  js: 'text/javascript', html: 'text/html; charset=utf-8', json: 'application/json',
  css: 'text/css', svg: 'image/svg+xml', webp: 'image/webp', jpg: 'image/jpeg',
  ogg: 'audio/ogg', woff2: 'font/woff2', lrc: 'text/plain',
};
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || undefined,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({viewport: {width: 1100, height: 680}});
page.setDefaultTimeout(20000);
const errors = [], requests = [];
page.on('pageerror', e => errors.push(String(e)));
const server = createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  try {
    assert.ok(path.startsWith(prefix));
    const file = decodeURIComponent(path.slice(prefix.length)) || 'index.html';
    const name = resolve(root, file);
    assert.ok(name.startsWith(root + sep));
    requests.push(file);
    const body = await readFile(name);
    res.setHeader('Content-Type', contentTypes[file.split('.').pop()] || 'application/octet-stream');
    res.end(body);
  } catch {
    errors.push('Не найден ' + path);
    res.writeHead(404).end();
  }
});
const click = selector => page.locator(selector).first().click();
const wait = selector => page.locator(selector).first().waitFor();
const key = code => page.keyboard.press(code);
const phase = name => wait('[data-phase="' + name + '"]');
const checkBounds = selector => page.locator(selector).first().evaluate(el => {
  const rect = el.getBoundingClientRect();
  if (rect.top < -1 || rect.bottom > innerHeight + 1 || rect.left < -1 || rect.right > innerWidth + 1 || rect.height < 1 || rect.width < 1) {
    throw new Error(el.className + ' вне экрана');
  }
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}${prefix}`;
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    errors.push('Запрос вне проекта ' + url);
    return route.abort();
  });
  await page.addInitScript(observeAudio);
  await page.addInitScript(() => {
    const mic = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.testTracks = [];
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await mic(constraints);
      window.testTracks.push(...stream.getAudioTracks());
      return stream;
    };
    const start = AudioBufferSourceNode.prototype.start;
    window.previewStarts = [];
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer && document.querySelector('[data-phase="menu"]')) {
        window.previewStarts.push({ duration: this.buffer.duration, at: args[0], offset: args[1] });
      }
      return start.apply(this, args);
    };
  });
  await page.goto(base + '?mute');
  await phase('title');
  await wait('.has-scene');
  assert.equal(requests.some(f => /\.(mp3|ogg)$/.test(f)), false);
  await click('.help');
  await wait('.help-dialog');
  await key('Escape');
  await click('.fn-tune');
  await click('.tuner .primary');
  await wait('.tuner .primary[aria-label="Выключить микрофон"]');
  assert.ok(requests.some(f => /^assets\/capture-worklet-.*\.js$/.test(f)));
  await click('.tuner .close');
  await click('.settings');
  await click('[data-q="low"]');
  await click('.fn-set__calbtn');
  await wait('.cv');
  await click('.fn-cal-cancel');
  await click('.fn-settings .close');
  await click('.fn-cta');
  await wait('.fn-row');
  const songs = await page.locator('.fn-row').evaluateAll(els => els.map(el => el.dataset.slug));
  assert.deepEqual(songs, catalog.map(s => s.slug));
  assert.ok(songs.length >= 12);
  assert.equal(await page.locator('.setlist .count').innerText(), String(songs.length));
  assert.equal(await page.locator('a[href*="breakdown"], .breakdown, .is-raw').count(), 0);
  assert.equal(requests.some(f => f.endsWith('.ogg')), false);
  for (const { slug, title } of catalog) {
    await click('[data-slug="' + slug + '"]');
    await wait('.fn-song');
    assert.equal(await page.locator('.fn-song__title').innerText(), title);
    assert.equal(await page.locator('button, a').filter({ hasText: /разбор|микшер|breakdown/i }).count(), 0);
    assert.equal(await page.locator('a[href*="breakdown"], [title*="разбор" i], [aria-label*="разбор" i]').count(), 0);
    const sleeve = page.locator('.sleeve');
    await sleeve.evaluate(img => img.decode());
    assert.ok(await sleeve.evaluate(img => img.naturalWidth > 0));
    for (const level of ['easy', 'medium', 'hard']) {
      await click('[data-l="' + level + '"]');
      assert.match(await page.locator('.fn-level.is-on .fn-level__n').innerText(), /^\d+ нот/);
    }
  }
  assert.equal(requests.some(f => f.endsWith('.ogg')), false);
  // Быстро пролистать несколько песен, пока не сработал таймер предпрослушивания.
  await page.evaluate(() => {
    document.querySelector('.menu-sound').click();
    const rows = document.querySelectorAll('.fn-row');
    for (const i of [1, 6, 2, 9, 3, 11]) rows[i].click();
  });
  await wait('.fn-menu.playing');
  const last = songs[11];
  const audioRequests = () => requests.filter(f => f.endsWith('.ogg'));
  assert.deepEqual(audioRequests().sort(), ['backing.ogg', 'guitar.ogg'].map(f => 'songs/' + last + '/' + f));
  const starts = await page.evaluate(() => window.previewStarts);
  assert.equal(starts.length, 2);
  assert.equal(starts[0].at, starts[1].at);
  assert.equal(starts[0].offset, starts[1].offset);
  await click('[data-l="medium"]');
  await page.waitForFunction(() => window.previewStarts.length === 3);
  assert.equal(audioRequests().at(-1), 'songs/' + last + '/guitar-medium.ogg');
  assert.equal(audioRequests().length, 3);
  await click('.menu-sound');
  await page.locator('.fn-menu.playing').waitFor({state:'detached'});
  await click('[data-slug="paper-stars"]');
  await click('[data-l="easy"]');
  await click('[data-s="75"]');
  await click('.fn-demo');
  await phase('play');
  assert.ok(requests.includes('songs/paper-stars/guitar-easy-75.ogg'));
  assert.ok(requests.includes('songs/paper-stars/backing-75.ogg'));
  await key('Space');
  await wait('.pause-panel');
  await page.waitForFunction(() => window.songContext.state === 'suspended');
  await click('.resume');
  await page.waitForFunction(() => window.songContext.state === 'running');
  const oldStart = await page.evaluate(() => window.songStarts.at(-1).at);
  await key('Space');
  await click('.restart');
  await page.waitForFunction(at => window.songStarts.at(-1).at > at, oldStart);
  await phase('play');
  assert.equal(await page.evaluate(() => window.songStarts.at(-1).offset), 0);
  await key('Escape');
  await phase('menu');
  await click('[data-s="100"]');
  await click('[data-slug="punch-the-clock"]');
  await key('ArrowDown');
  await wait('[data-slug="paper-stars"].is-sel');
  await key('Enter');
  await phase('play');
  assert.ok(requests.includes('songs/paper-stars/guitar-easy.ogg'));
  assert.ok(await page.evaluate(() => window.testTracks.some(t => t.readyState === 'live' && t.enabled)));
  assert.equal(await page.locator('.fn-mode').isVisible(), false);
  await click('.fn-pause');
  await click('.exit');
  await phase('menu');
  await page.waitForFunction(() => window.testTracks.every(t => t.readyState === 'ended'));
  assert.equal(await page.evaluate(() => localStorage.getItem('acoustic-hero.best')), null);

  // Без WebGL оставляем игру доступной на статичном фоне.
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      return type === 'webgl2' ? null : get.call(this, type, ...rest);
    };
  });
  await page.goto(base + '?mute&song=punch-the-clock');
  await page.locator('.st3-fallback').waitFor({state:'attached'});
  await wait('.fn-row');
  for (const [width,height] of [[390,844], [667,375], [844,390], [1280,720]]) {
    await page.setViewportSize({width, height});
    await key('ArrowUp');
    await wait('[data-slug="' + songs.at(-1) + '"].is-sel');
    await page.waitForFunction(() => {
      const box = document.querySelector('.fn-list').getBoundingClientRect();
      const row = document.querySelector('.fn-row.is-sel').getBoundingClientRect();
      return row.left >= box.left - 1 && row.right <= box.right + 1 &&
        row.top >= box.top - 1 && row.bottom <= box.bottom + 1;
    });
    await checkBounds('.fn-row.is-sel');
    assert.equal(await page.locator('.fn-song__title').innerText(), catalog.at(-1).title);
    assert.ok(await page.locator('.fn-list').evaluate(list => list.scrollTop > 0 || list.scrollLeft > 0));
    for (const s of ['.fn-levels','.fn-go','.fn-demo','.settings']) await checkBounds(s);
    await key('ArrowDown');
    await wait('[data-slug="punch-the-clock"].is-sel');
  }
  await click('.fn-demo');
  await phase('play');
  await page.waitForFunction(() => Number(document.querySelector('.ah-score__value').textContent.replace(/\D/g,'')) > 0);
  await page.waitForFunction(() => document.querySelector('.fn-lyric')?.textContent === 'Five to five and the belt runs slow');
  await key('Escape');
  await phase('menu');
  assert.equal(await page.locator('.fn-lyric').textContent(), '');
  assert.equal(await page.evaluate(() => localStorage.getItem('acoustic-hero.best')), null);
  if (process.argv.includes('--matrix')) await checkMatrix(page, root, base, catalog);
  assert.ok(!requests.some(f => /breakdown|studio-|\.(?:mid|mp3|wav)$/i.test(f)));
  assert.deepEqual(errors, []);
  console.log('OK · ' + songs.length + ' песен, тюнер, калибровка, уровни, прокрутка, предпрослушивание, пауза, текст и игра без WebGL');
} finally {
  if (errors.length) console.error(errors);
  server.close();
  await browser.close();
}
