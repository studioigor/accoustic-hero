// node smoke/recovery.mjs [каталог сборки]
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import { preview } from 'vite';

const server = await preview({
  configFile: false,
  build: { outDir: process.argv[2] ?? 'dist' },
  preview: { host: '127.0.0.1', port: 0 },
});
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-webgl'],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const click = selector => page.locator(selector).click();
  const wait = selector => page.locator(selector).waitFor();
  await page.addInitScript(() => {
    localStorage.setItem('acoustic-hero.config', JSON.stringify({ inputDeviceId: 'disconnected' }));
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.micRequests = [];
    navigator.mediaDevices.getUserMedia = constraints => {
      window.micRequests.push(constraints.audio.deviceId?.exact ?? 'default');
      return open(constraints);
    };
  });

  // Временная ошибка загрузки одной песни. Повтор без перезагрузки страницы.
  await page.route('**/paper-stars/chart.json*', route => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto(server.resolvedUrls.local[0] + '?song=paper-stars&mute');
  await wait('.fn-raw button');
  assert.doesNotMatch(await page.locator('.fn-menu').innerText(), /npm|chart\.json|импорт/i);
  await click('.fn-raw button');
  await wait('.fn-song');
  assert.equal(await page.locator('.fn-song__title').innerText(), 'Paper Stars');
  await click('.fn-demo');
  await wait('[data-phase=play]');
  await page.keyboard.press('Escape');

  // Сохранённого входа больше нет. Только игрок может выбрать другой.
  await click('.fn-go');
  await wait('.feedback:not(:empty)');
  assert.match(await page.locator('.feedback').innerText(), /выбери другой вход/);
  await click('.menu-tune');
  await click('.tuner .primary');
  await wait('.tn-status:has-text("выбери другой вход")');
  await click('.tuner .close');
  await click('.settings');
  await page.locator('.fn-select option:checked:disabled').waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Проверить вход' }).click();
  await wait('.fn-set__hint:has-text("выбери другой вход")');
  await click('.fn-set__calbtn');
  await wait('.fn-set__cal:has-text("выбери другой вход")');
  assert.deepEqual(await page.evaluate(() => window.micRequests), Array(4).fill('disconnected'));
  await page.locator('.fn-select').selectOption({ value: '' });
  await click('.fn-settings .close');
  await click('.fn-go');
  await wait('[data-phase=play]');
  assert.equal(await page.evaluate(() => window.micRequests.at(-1)), 'default');
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  console.log('OK · повтор загрузки песни и явный выбор микрофона после отключения');
} finally {
  await browser?.close();
  await server.close();
}
