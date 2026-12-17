import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Сопоставляем URL с тем AudioBuffer, который игра передала в start().
// Ключи слабые, чтобы тест не удерживал в памяти декодированную библиотеку.
export function observeAudio() {
  const urls = new WeakMap();
  const data = Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer = async function (...args) {
    const bytes = await data.apply(this, args);
    urls.set(bytes, this.url);
    return bytes;
  };
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = async function (...args) {
    const url = urls.get(args[0]);
    const buffer = await decode.apply(this, args);
    urls.set(buffer, url);
    return buffer;
  };
  const start = AudioBufferSourceNode.prototype.start;
  window.songStarts = [];
  AudioBufferSourceNode.prototype.start = function (...args) {
    const url = urls.get(this.buffer);
    if (url) {
      const { duration, sampleRate, numberOfChannels } = this.buffer;
      window.songStarts.push({ url, duration, sampleRate, numberOfChannels, at: args[0], offset: args[1] });
      window.songContext = this.context;
    }
    return start.apply(this, args);
  };
}

export async function checkMatrix(page, root, base, catalog) {
  let pairs = 0;
  for (const { slug, title } of catalog) {
    const chart = JSON.parse(await readFile(join(root, 'songs', slug, 'chart.json'), 'utf8'));
    await page.locator(`.fn-row[data-slug="${slug}"]`).click();
    assert.equal(await page.locator('.fn-song__title').innerText(), title);
    for (const speed of [100, 75, 50]) {
      for (const level of ['easy', 'medium', 'hard']) {
        const key = slug + ' ' + level + ' ' + speed;
        const events = chart.levels[level];
        assert.ok(events.length, key);
        const count = await page.evaluate(({ level, speed }) => {
          document.querySelector(`.fn-level[data-l="${level}"]`).click();
          document.querySelector(`.fn-speed [data-s="${speed}"]`).click();
          window.songStarts.length = 0;
          const notes = document.querySelector('.fn-level.is-on .fn-level__n').textContent;
          document.querySelector('.fn-demo').click();
          return parseInt(notes, 10);
        }, { level, speed });
        assert.equal(count, events.reduce((n, e) => n + e.notes.length, 0), key);
        await page.locator('[data-phase=play]').waitFor();
        const pair = await page.evaluate(() => window.songStarts);
        assert.equal(pair.length, 2, key);
        const ending = (speed === 100 ? '' : '-' + speed) + '.ogg';
        const guitar = level === 'hard' ? 'guitar' : 'guitar-' + level;
        const urls = ['backing', guitar].map(name => new URL(`songs/${slug}/${name}${ending}`, base).href);
        assert.deepEqual(pair.map(p => p.url).sort(), urls.sort(), key);
        const seconds = chart.duration * 100 / speed;
        for (const p of pair) {
          assert.ok(p.numberOfChannels && p.sampleRate > 0, key);
          assert.ok(Math.abs(p.duration - seconds) < .035, key);
          assert.equal(p.offset, 0, key);
        }
        assert.ok(Math.abs(pair[0].duration - pair[1].duration) < .035, key);
        assert.equal(pair[0].at, pair[1].at, key);
        assert.ok(pair[0].at > 0, key);
        if (process.env.AH_REPORT) console.log('pair', JSON.stringify({ slug, speed, level, count, seconds, pair }));
        pairs++;
        await page.keyboard.press('Escape');
        await page.locator('[data-phase=menu]').waitFor();
      }
    }
  }
  assert.equal(pairs, catalog.length * 9);
  console.log('OK · ' + pairs + ' пар дорожек в игре');
}
