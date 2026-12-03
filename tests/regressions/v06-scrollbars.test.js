// v0.6: scroll bars in the site's colors, and the admin sidebar's user box
// (initials, name, roles, Sign Out) always in view.
//
//   - in a short window only the sidebar menu scrolls; Sign Out stays visible
//     with the menu and the page scrolled to their ends
//   - the page, the sidebar menu and the field app set their scroll bar colors
//   - the pop-up body keeps its hand-drawn bar (scrollbar-color back to auto)
//   - on a phone the menu is still a button that opens and closes

const t = require('./lib')(__filename);
const phone = require('./phone');

t.run(async ({ launch, base, helpers, PASSWORD }) => {
  const browser = await launch();

  // ------------------------------------------------------------------ desktop, short window
  const context = await browser.newContext({ viewport: { width: 1280, height: 500 } });
  const page = await context.newPage();
  await helpers.signIn(page, base, 'admin.demo@example.org', PASSWORD);
  await page.goto(`${base}/admin`);

  const measure = () =>
    page.evaluate(() => {
      const css = (el) => getComputedStyle(el);
      const side = document.querySelector('.sidebar');
      const nav = side.querySelector('nav');
      const out = side.querySelector('.sidebar-user button').getBoundingClientRect();
      const box = side.querySelector('.sidebar-user').getBoundingClientRect();
      return {
        sideOverflow: css(side).overflowY,
        sideFits: side.scrollHeight <= side.clientHeight + 1,
        navOverflow: css(nav).overflowY,
        navScrolls: nav.scrollHeight > nav.clientHeight + 1,
        navTop: nav.scrollTop,
        outVisible: out.top >= 0 && out.bottom <= innerHeight && out.height > 0,
        boxBottom: Math.round(innerHeight - box.bottom),
        pageBar: css(document.documentElement).scrollbarColor,
        navBar: css(nav).scrollbarColor,
        navWidth: css(nav).scrollbarWidth,
      };
    });

  let m = await measure();
  t.check('the sidebar itself does not scroll', m.sideOverflow === 'visible' && m.sideFits, JSON.stringify(m));
  t.check('the menu is the part that scrolls in a short window', m.navOverflow === 'auto' && m.navScrolls, JSON.stringify(m));
  t.check('Sign Out is in view before any scrolling', m.outVisible);

  // Scroll the menu to its end, and the page to its end.
  await page.evaluate(() => {
    const nav = document.querySelector('.sidebar nav');
    nav.scrollTop = nav.scrollHeight;
    scrollTo(0, document.documentElement.scrollHeight);
  });
  const before = m.boxBottom;
  m = await measure();
  t.check('the menu really scrolled', m.navTop > 0, String(m.navTop));
  t.check('Sign Out is still in view with the menu and the page scrolled to the end', m.outVisible);
  t.check('...and the user box did not move', m.boxBottom === before, `${before} -> ${m.boxBottom}`);

  // The last menu item can be reached and is not hidden behind the user box.
  const last = await page.evaluate(() => {
    const links = document.querySelectorAll('.sidebar nav a');
    const a = links[links.length - 1].getBoundingClientRect();
    const box = document.querySelector('.sidebar-user').getBoundingClientRect();
    return a.bottom <= box.top + 1;
  });
  t.check('the last menu item sits above the user box when scrolled to', last);

  // Keyboard: focusing the last link scrolls it into view inside the menu.
  await page.evaluate(() => { document.querySelector('.sidebar nav').scrollTop = 0; });
  const focused = await page.evaluate(() => {
    const links = document.querySelectorAll('.sidebar nav a');
    const a = links[links.length - 1];
    a.focus();
    const r = a.getBoundingClientRect();
    const nav = document.querySelector('.sidebar nav').getBoundingClientRect();
    return r.top >= nav.top - 1 && r.bottom <= nav.bottom + 1;
  });
  t.check('a focused menu link is scrolled into view', focused);

  // ------------------------------------------------------------------ colors
  t.check('the admin page sets its scroll bar colors', m.pageBar !== 'auto' && m.pageBar !== undefined, String(m.pageBar));
  t.check('the sidebar menu has its own, different, thin bar', m.navBar !== 'auto' && m.navBar !== m.pageBar && m.navWidth === 'thin', `${m.navBar} / ${m.navWidth}`);

  // A tall window: the box sits at the bottom of the sidebar and nothing scrolls.
  await page.setViewportSize({ width: 1280, height: 1100 });
  m = await measure();
  t.check('in a tall window the menu does not scroll and the box is at the bottom', !m.navScrolls && m.outVisible && m.boxBottom < 60, JSON.stringify(m));

  // The pop-up keeps its hand-drawn bar: the inherited color is switched off.
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto(`${base}/admin/users`);
  await page.click('a[data-modal][href^="/admin/users/new"]');
  await page.waitForSelector('#admin-modal[open] #temp_password', { state: 'attached' });
  const modalBar = await page.evaluate(() => getComputedStyle(document.querySelector('#admin-modal[open] .modal-body')).scrollbarColor);
  t.check('the pop-up body keeps its own hand-drawn bar', modalBar === 'auto', String(modalBar));
  await context.close();

  // ------------------------------------------------------------------ phone-size admin
  const small = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const sp = await small.newPage();
  await helpers.signIn(sp, base, 'admin.demo@example.org', PASSWORD);
  await sp.goto(`${base}/admin`);
  const closed = await sp.evaluate(() => !document.querySelector('.sidebar details').open && getComputedStyle(document.querySelector('.sidebar nav')).overflowY === 'visible');
  t.check('on a phone the menu starts closed and has no scroll area of its own', closed);
  await sp.click('.sidebar summary');
  t.check('...and it opens, showing Sign Out', await sp.locator('.sidebar-user button').isVisible());
  await small.close();

  // ------------------------------------------------------------------ field app
  const app = await phone.open(browser, base, helpers, 'field.demo@example.org');
  const appBar = await app.page.evaluate(() => getComputedStyle(document.documentElement).scrollbarColor);
  t.check('the field app sets its scroll bar colors', appBar !== 'auto' && appBar !== undefined, String(appBar));
  await app.context.close();

  await browser.close();
});
