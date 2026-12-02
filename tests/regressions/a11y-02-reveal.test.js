// A11Y-02 (High): the scroll-in animation must never leave content invisible.
// Before v0.4 an element was "in view" only when 8% of ITS OWN height showed, so
// the privacy policy (one block about 6,700 px tall) stayed at opacity 0 on a
// short phone, and /projects had no cards on a phone turned sideways or at
// 400% zoom.
//
// The test opens /privacy and /projects at five small window sizes, scrolls
// through each page, and checks that nothing which holds content is still
// transparent. The 1.5-second fallback is switched OFF while scrolling (the
// page's own timer for it is ignored), so this proves the observer rules
// themselves; a last check then shows the fallback on its own.

const t = require('./lib')(__filename);

t.run(async ({ launch, base, knex }) => {
  const browser = await launch();
  // Enough projects that /projects is taller than a phone screen several times over.
  await knex.raw(`insert into core.project (name, project_type_id, pillar_id, description, village, province_id, latitude, longitude, start_date, slug)
    select 'Reveal project '||g, (select id from core.project_type where code = 'project'), (select id from core.pillar order by id limit 1), 'A project for the reveal test with some words in it.', 'Village '||g,
           (select id from core.province order by id limit 1), -9, 160, date '2021-01-01', 'reveal-project-'||g from generate_series(1, 30) g`);

  const SIZES = [
    ['360x560', 360, 560], ['320x568', 320, 568], ['phone sideways 667x375', 667, 375], ['phone sideways 844x390', 844, 390], ['400% zoom (320x256)', 320, 256],
  ];

  // Everything the reveal could hide: the marked elements, the children of marked groups,
  // and the sections the script marks itself.
  const hiddenOnes = () => {
    const els = new Set([...document.querySelectorAll('[data-reveal]'), ...document.querySelectorAll('[data-reveal-group] > *')]);
    const out = [];
    els.forEach((el) => {
      const r = el.getBoundingClientRect();
      const text = (el.textContent || '').trim();
      if (r.height === 0 || !text) return; // nothing to read
      if (Number(getComputedStyle(el).opacity) < 0.99) out.push(`${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]} (${Math.round(r.height)} px tall)`);
    });
    return out;
  };

  for (const path of ['/privacy', '/projects']) {
    for (const [label, width, height] of SIZES) {
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      // Ignore the page's 1.5-second fallback timer so only the observer rules are tested.
      await page.addInitScript(() => {
        const original = window.setTimeout;
        window.setTimeout = function patched(fn, delay, ...args) { return delay === 1500 ? 0 : original.call(window, fn, delay, ...args); };
      });
      await page.goto(`${base}${path}`, { waitUntil: 'load' });
      const total = await page.evaluate(() => document.documentElement.scrollHeight);
      // Scroll through the page a half screen at a time, as a reader would.
      // The page's height is read again at every step: photos load as they come
      // into view, so the page a reader scrolls through can be taller than it
      // was at the start. (Measured once, the scroll sometimes stopped short
      // of the last card on a busy computer and the test failed by chance.)
      let bottom = total;
      for (let y = 0; y < bottom + height; y += Math.max(120, Math.floor(height / 2))) {
        bottom = await page.evaluate((top) => { window.scrollTo(0, top); return document.documentElement.scrollHeight; }, y);
        await page.waitForTimeout(80);
      }
      await page.waitForTimeout(1000); // the fade takes 0.6 s
      const stillHidden = await page.evaluate(hiddenOnes);
      const marked = await page.evaluate(() => document.querySelectorAll('[data-reveal], [data-reveal-group] > *').length);
      t.check(`${path} at ${label}: nothing with content stays transparent after scrolling through (${marked} animated parts, page ${total} px tall)`, stillHidden.length === 0 && marked > 0, stillHidden.slice(0, 3).join('; '));
      await context.close();
    }
  }

  // --- the safety net on its own: no scrolling at all, a very short window.
  // v0.5: the safety net shows what the reader has REACHED (everything whose top
  // is above the bottom of the window), not the whole page, so sections further
  // down still fade in on scroll (tests/regressions/v05-home-header-fades.test.js).
  const context = await browser.newContext({ viewport: { width: 320, height: 256 } });
  const page = await context.newPage();
  await page.goto(`${base}/projects`, { waitUntil: 'load' });
  await page.waitForTimeout(2600);
  const reachedButHidden = await page.evaluate(() => {
    const els = new Set([...document.querySelectorAll('[data-reveal]'), ...document.querySelectorAll('[data-reveal-group] > *')]);
    return [...els].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && (el.textContent || '').trim() && r.top < window.innerHeight && Number(getComputedStyle(el).opacity) < 0.99;
    }).length;
  });
  t.check('with no scrolling at all, everything the reader can see is visible 1.5 seconds after the page is ready', reachedButHidden === 0, `${reachedButHidden} hidden`);
  await context.close();

  // --- with reduced motion nothing is ever hidden
  const calm = await browser.newContext({ viewport: { width: 360, height: 560 }, reducedMotion: 'reduce' });
  const calmPage = await calm.newPage();
  await calmPage.goto(`${base}/privacy`, { waitUntil: 'load' });
  t.check('with reduced motion the page is visible straight away', (await calmPage.evaluate(hiddenOnes)).length === 0);
  await calm.close();
});
