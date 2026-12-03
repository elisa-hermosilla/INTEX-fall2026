// v0.5 field app screens: photos before people, two photo buttons, the iPhone
// install steps, "Return to Admin Site", and matching English/Pijin strings.

const fs = require('fs');
const path = require('path');
const t = require('./lib')(__filename);
const phone = require('./phone');

function strings(code) {
  const holder = {};
  new Function('window', 'self', 'globalThis', fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'app', 'strings', `${code}.js`), 'utf8')).call(holder, holder, holder, holder);
  return holder.SRCA.strings[code];
}

t.run(async ({ base, launch, helpers }) => {
  const en = Object.keys(strings('en'));
  const pis = Object.keys(strings('pis'));
  t.check('every string key exists in English and Pijin', en.every((k) => pis.includes(k)) && pis.every((k) => en.includes(k)), JSON.stringify(en.filter((k) => !pis.includes(k)).concat(pis.filter((k) => !en.includes(k)))));

  const browser = await launch();

  // ---------------------------------------------------------------- admin + field: form and return link
  const { page } = await phone.open(browser, base, helpers, 'admin.demo@example.org');
  const link = page.locator('[data-slot="adminSite"]');
  t.check('"Return to Admin Site" is shown to someone with admin access', (await link.isVisible()) && (await link.textContent()).trim() === 'Return to Admin Site');
  const box = await link.boundingBox();
  const h1 = await page.locator('#screen h1').boundingBox();
  t.check('it is to the right of the greeting and at least 24 px tall', box.x > h1.x && box.height >= 24, JSON.stringify({ box, h1 }));

  await phone.go(page, '#/new');
  await page.waitForSelector('h1:has-text("Record an entry")');
  // v0.6: photos are on step 1 and the people in them are added on step 2, so
  // the photo is still taken first and then the worker says who is in it.
  t.check('Photos are on step 1 and People come on the next step', (await page.isVisible('[data-slot="photoSection"]')) && (await page.locator('[data-slot="addPerson"]').count()) === 0 && (await page.getAttribute('[data-slot="photoSection"] h2', 'data-t')) === 'form.photosTitle');
  const take = await page.getAttribute('#f-photo-take', 'capture');
  const choose = await page.evaluate(() => { const i = document.getElementById('f-photos'); return { multiple: i.multiple, capture: i.hasAttribute('capture'), accept: i.accept }; });
  t.check('"Take Photo" opens the camera', take === 'environment' && (await page.getAttribute('#f-photo-take', 'accept')) === 'image/*' && !(await page.evaluate(() => document.getElementById('f-photo-take').multiple)));
  t.check('"Choose Photos" allows several and has no capture', choose.multiple && !choose.capture && choose.accept === 'image/*', JSON.stringify(choose));
  t.check('both photo buttons are labelled', (await page.locator('label[for="f-photo-take"]').textContent()).trim() === 'Take Photo' && (await page.locator('label[for="f-photos"]').textContent()).trim() === 'Choose Photos');

  // Photos taken before any person exists are still listed, and consent rules still apply on save.
  const sharp = require('sharp');
  const jpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#336699' } }).jpeg().toBuffer();
  await page.setInputFiles('#f-photo-take', { name: 'camera.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await page.setInputFiles('#f-photos', [{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: jpeg }, { name: 'b.jpg', mimeType: 'image/jpeg', buffer: jpeg }]);
  await phone.until(async () => (await page.locator('.thumb-tile').count()) === 3, 20);
  t.check('both buttons feed one list', (await page.locator('.thumb-tile').count()) === 3);
  await page.close();

  // ---------------------------------------------------------------- field only: no return link
  const field = await phone.open(browser, base, helpers, 'field.demo@example.org');
  t.check('"Return to Admin Site" is not shown to field-only staff', !(await field.page.locator('[data-slot="adminSite"]').isVisible()));
  await field.context.close();

  // ---------------------------------------------------------------- iPhone: Safari steps
  const ios = await browser.newContext({ viewport: { width: 390, height: 800 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' });
  const p = await ios.newPage();
  await p.goto(`${base}/app/`);
  await p.waitForSelector('[data-slot="open"]', { timeout: 20000 });
  await p.click('[data-slot="open"]');
  t.check('on an iPhone the Safari steps show and the Android steps do not', (await p.locator('[data-platform="ios"]').isVisible()) && !(await p.locator('[data-platform="android"]').isVisible()));
  t.check('the iPhone steps name Safari, Share and Add to Home Screen', /Safari/.test(await p.textContent('[data-platform="ios"]')) && /Share/.test(await p.textContent('[data-platform="ios"]')) && /Add to Home Screen/.test(await p.textContent('[data-platform="ios"]')));
  await ios.close();
  await browser.close();
});
