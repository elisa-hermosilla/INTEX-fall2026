// v0.7 field app, step 3 (who is in each photo): on a phone, tapping the
// search box scrolls it up under the top bar, so the box and the first names
// are not hidden by the on-screen keyboard. On a computer nothing moves.
//
// The test browser has no on-screen keyboard, so this checks where the box
// ends up: in the top part of the screen, with names visible in the upper
// half (a phone keyboard covers roughly the lower 45%).

const sharp = require('sharp');
const t = require('./lib')(__filename);
const phone = require('./phone');

const A = 'field.demo@example.org';

t.run(async ({ base, launch, helpers }) => {
  const browser = await launch();
  const jpeg = (color) => sharp({ create: { width: 400, height: 300, channels: 3, background: color } }).jpeg().toBuffer();

  // Opens the app, starts an entry with one photo and four people, and stops on step 3.
  async function toPhotoStep(options) {
    const context = await browser.newContext(options);
    await context.addInitScript(() => {
      if (self.ServiceWorkerRegistration) Object.defineProperty(ServiceWorkerRegistration.prototype, 'sync', { get() { return undefined; } });
    });
    const page = await context.newPage();
    page.on('dialog', (d) => d.accept());
    await phone.signInApp(page, base, helpers, A);
    await page.waitForSelector('h1:has-text("Hello")', { timeout: 20000 });
    const projectId = await page.evaluate(() => self.SRCA.db.lookup('projects').then((p) => p.find((x) => x.assigned).id));
    await phone.go(page, '#/new');
    await page.waitForSelector('h1:has-text("Record an entry")');
    await phone.fillDetails(page, { project: projectId, type: 'people_served', served: 4, note: 'photo search test' });
    await page.setInputFiles('#f-photos', [{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg('#336699') }]);
    await page.waitForSelector('.thumb-tile');
    await page.click('[data-slot="next"]');
    await page.waitForFunction(() => location.hash.endsWith('/2'));
    for (const name of ['Mary', 'Tom', 'Ruth', 'Sam']) await phone.addPerson(page, { name });
    await page.click('[data-slot="next"]');
    await page.waitForFunction(() => location.hash.endsWith('/3'));
    await page.waitForSelector('#ph-search');
    return { context, page };
  }
  const where = (page) => page.evaluate(() => {
    const search = document.getElementById('ph-search').getBoundingClientRect();
    const header = document.querySelector('.app-header').getBoundingClientRect();
    const names = [...document.querySelectorAll('[data-slot="suggest"] button')].map((b) => b.getBoundingClientRect());
    return { searchTop: Math.round(search.top), headerBottom: Math.round(header.bottom), firstNameBottom: names.length ? Math.round(names[0].bottom) : null, height: innerHeight, scrollY: Math.round(scrollY),
      room: document.body.classList.contains('kbd-room'), active: document.activeElement.id === 'ph-search' };
  });

  // ------------------------------------------------------------------ a phone (touch screen)
  const touch = await toPhotoStep({ viewport: { width: 390, height: 740 }, hasTouch: true, isMobile: true });
  let before = await where(touch.page);
  t.check('on step 3 the search box starts below the photo, in the lower part of the screen', before.searchTop > before.height * 0.45 && !before.room, JSON.stringify(before));
  await touch.page.tap('#ph-search');
  await touch.page.waitForTimeout(1200);
  let after = await where(touch.page);
  t.check('tapping the search box makes it active', after.active);
  t.check('...and scrolls it up to just under the top bar, not behind it', after.searchTop >= after.headerBottom && after.searchTop < after.height * 0.3, JSON.stringify(after));
  t.check('...with the first name in the upper half of the screen, clear of the keyboard', after.firstNameBottom !== null && after.firstNameBottom < after.height * 0.55, JSON.stringify(after));
  // Picking a name keeps the box where it is, still active, with the next name in view.
  await touch.page.tap('[data-slot="suggest"] button:has-text("Mary")');
  await touch.page.waitForTimeout(500);
  const picked = await where(touch.page);
  t.check('picking a name leaves the search box active and in place', picked.active && Math.abs(picked.searchTop - after.searchTop) <= 2 && picked.firstNameBottom < picked.height * 0.55, JSON.stringify(picked));
  await touch.page.evaluate(() => document.getElementById('ph-search').blur());
  t.check('leaving the search box takes the extra room away again', !(await where(touch.page)).room);
  await touch.context.close();

  // ------------------------------------------------------------------ a computer (mouse): nothing moves
  const desk = await toPhotoStep({ viewport: { width: 390, height: 740 } });
  await desk.page.evaluate(() => document.getElementById('ph-search').scrollIntoView({ block: 'center' }));
  before = await where(desk.page);
  await desk.page.click('#ph-search');
  await desk.page.waitForTimeout(700);
  after = await where(desk.page);
  t.check('with a mouse, clicking the search box does not move the page', after.active && after.scrollY === before.scrollY && !after.room, `${before.scrollY} -> ${after.scrollY}`);
  await desk.context.close();
  await browser.close();
});
