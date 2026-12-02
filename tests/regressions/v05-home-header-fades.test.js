// v0.5 review: the home header and the scroll fade-ins.
//
//  1. The home header fills one laptop screen: "What guides us" starts at or
//     below the bottom of the window at 1366x768 and 1440x900. The photo is a
//     rounded rectangle inside the page, larger than the text side.
//  2. Sections fade in WHEN YOU SCROLL TO THEM. Before this fix a safety net
//     showed the whole page 1.5 seconds after load, so everything had already
//     "loaded in" by the time a reader scrolled down.
//  3. The safety net still works: whatever the reader has reached is visible.
//  4. The header photo fades in when its file has arrived.
//  5. With JavaScript off, or reduced motion, nothing is hidden.
//
// Set SHOTS=<folder> to also save screenshots.

const path = require('node:path');
const t = require('./lib')(__filename);

t.run(async ({ base, sql, launch }) => {
  // Give the home header a real photo (any publishable one), as staff would in Site Management.
  const photo = (await sql('select id from report.v_publishable_photo order by id limit 1'))[0];
  await sql(`update cms.page_block b set photo_id = ? from cms.page p where p.id = b.page_id and p.slug = 'home' and b.block_key = 'hero_photo'`, [photo.id]);

  const browser = await launch();
  const shots = process.env.SHOTS;

  // ---- 1. one laptop screen
  for (const [width, height] of [[1366, 768], [1440, 900]]) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await page.goto(`${base}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const m = await page.evaluate(() => {
      const box = (sel) => document.querySelector(sel).getBoundingClientRect();
      const media = document.querySelector('.hero-media');
      return { next: box('#what-guides-us').top, text: box('.hero-text'), media: box('.hero-media'), radius: getComputedStyle(media).borderTopLeftRadius, clip: getComputedStyle(media).clipPath, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
    });
    t.check(`${width}x${height}: "What guides us" starts below the window`, m.next >= height - 1, `starts at ${Math.round(m.next)} px`);
    t.check(`${width}x${height}: the photo is a rounded rectangle (no diagonal), inside the page`, m.radius !== '0px' && m.clip === 'none' && m.media.right < width - 8, `${m.radius}, ${m.clip}, right edge ${Math.round(m.media.right)}`);
    t.check(`${width}x${height}: the photo is larger than the text column and fits the window`, m.media.width > m.text.width && m.media.bottom <= height && m.media.height >= height * 0.45, `${Math.round(m.media.width)} x ${Math.round(m.media.height)} against a ${Math.round(m.text.width)} px text column`);
    t.check(`${width}x${height}: no sideways scroll`, !m.overflow);
    if (shots) await page.screenshot({ path: path.join(shots, `home-${width}.png`) });
    await context.close();
  }

  // ---- phones: stacked, text first
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${base}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const m = await page.evaluate(() => ({ text: document.querySelector('.hero-text').getBoundingClientRect().top, media: document.querySelector('.hero-media').getBoundingClientRect().top, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 }));
    t.check('phone: the text comes first, the photo below it, no sideways scroll', m.text < m.media && !m.overflow, JSON.stringify(m));
    if (shots) await page.screenshot({ path: path.join(shots, 'home-390.png'), fullPage: false });
    await context.close();
  }

  // ---- 2 and 3. fade in on scroll, on Home and About
  const opacityOf = (page, sel) => page.evaluate((s) => Number(getComputedStyle(document.querySelector(s)).opacity), sel);
  for (const [url, far] of [['/', '#partners'], ['/about', '#board-title']]) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();
    await page.goto(`${base}${url}`, { waitUntil: 'load' });
    await page.waitForTimeout(2600); // well past the old "show everything after 1.5 s"
    const top = await page.evaluate((s) => document.querySelector(s).getBoundingClientRect().top, far);
    t.check(`${url}: ${far} is below the first screen`, top > 768, `${Math.round(top)} px`);
    t.check(`${url}: a section far below is still waiting 2.6 s after load (it has not faded in yet)`, (await opacityOf(page, far)) < 0.05, String(await opacityOf(page, far)));
    const first = url === '/' ? '.hero-text' : 'main [data-reveal]';
    t.check(`${url}: what is on the first screen is visible`, (await opacityOf(page, first)) > 0.99);
    await page.evaluate((s) => document.querySelector(s).scrollIntoView({ block: 'center' }), far);
    await page.waitForTimeout(150);
    const during = await opacityOf(page, far);
    await page.waitForTimeout(1200);
    t.check(`${url}: scrolling to it fades it in`, (await opacityOf(page, far)) > 0.99 && during < 0.99, `${during.toFixed(2)} just after arriving, ${await opacityOf(page, far)} a moment later`);
    await context.close();
  }

  // ---- 3. the safety net alone: the observer never fires, the reader scrolls
  {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();
    await page.addInitScript(() => {
      // An observer that never reports anything.
      window.IntersectionObserver = function Silent() { this.observe = () => {}; this.unobserve = () => {}; this.disconnect = () => {}; };
    });
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForTimeout(2300);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(3000); // the last group's items appear one after another, then fade
    const hidden = await page.evaluate(() => [...document.querySelectorAll('[data-reveal], [data-reveal-group] > *')].filter((el) => el.textContent.trim() && Number(getComputedStyle(el).opacity) < 0.99).length);
    t.check('with a dead observer, scrolling to the end shows everything', hidden === 0, `${hidden} still hidden`);
    await context.close();
  }

  // ---- 4. the header photo fades in when its file arrives
  {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('**/media/**', async (route) => { await held; await route.continue(); });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(900);
    const img = '.hero-media img[data-fade-on-load]';
    t.check('the header photo is marked to fade in', (await page.locator(img).count()) === 1);
    t.check('while the file is still loading, the photo is transparent and its space is reserved', (await opacityOf(page, img)) < 0.05 && (await page.evaluate(() => document.querySelector('.hero-media').getBoundingClientRect().height)) > 200);
    const before = await page.evaluate(() => document.querySelector('#what-guides-us').getBoundingClientRect().top);
    release();
    await page.waitForFunction((s) => document.querySelector(s).classList.contains('is-loaded'), img);
    await page.waitForTimeout(120);
    const during = await opacityOf(page, img);
    await page.waitForTimeout(900);
    const after = await page.evaluate(() => document.querySelector('#what-guides-us').getBoundingClientRect().top);
    t.check('when it arrives it fades in (not a sudden appearance)', during < 0.99 && (await opacityOf(page, img)) > 0.99, `${during.toFixed(2)} then ${await opacityOf(page, img)}`);
    t.check('nothing moved when the photo arrived', Math.abs(after - before) < 1, `${before} then ${after}`);
    await context.close();
  }

  // ---- 5. JavaScript off, and reduced motion: nothing hidden
  for (const [label, options] of [['JavaScript off', { javaScriptEnabled: false }], ['reduced motion', { reducedMotion: 'reduce' }]]) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, ...options });
    const page = await context.newPage();
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForTimeout(1200);
    const html = await page.content();
    // Computed styles are read by the test runner itself, so this works with page scripts off.
    const hidden = await page.locator('[data-reveal], [data-reveal-group] > *, .hero-media img, .hero-text').evaluateAll((els) => els.filter((el) => Number(getComputedStyle(el).opacity) < 0.99).length);
    t.check(`${label}: nothing on Home is hidden`, hidden === 0 && html.includes('What guides us'), `${hidden} hidden`);
    await context.close();
  }
});
