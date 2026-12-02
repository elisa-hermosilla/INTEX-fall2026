// PUB-02 and A11Y-03 / A11Y-09 (public part), in a real browser:
//   - the inquiry pop-up says WHY a send failed (rate limit, server error, no
//     connection), each with its own true sentence;
//   - Escape, the Close button and a click outside ask before throwing away typed text;
//   - the skip link is visible, above the sticky top bar, when it takes focus;
//   - the Info menu's expanded state is true while it is open;
//   - Escape closes a map pin's pop-up and puts focus back on the pin;
//   - the partners strip has a working pause button.

const t = require('./lib')(__filename);

t.run(async ({ launch, base, sql }) => {
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });

  // --- the pop-up
  const open = async () => {
    // force: the link animates while hovered, so it is never "stable" for the click check.
    await page.click('.main-nav a[data-inquiry-open="donor"]', { force: true });
    await page.waitForSelector('#inquiry-dialog[open] [data-inquiry-form]');
  };
  const fillValid = async () => {
    await page.fill('#dlg-name', 'Pop Up Person');
    await page.fill('#dlg-email', 'popup.person@example.org');
    await page.selectOption('#dlg-region', { index: 1 });
    await page.fill('#dlg-message', 'A message typed in the pop-up.');
    await page.check('#dlg-consent');
    await page.check('#inquiry-dialog input[name="pillars"] >> nth=0');
    await page.check('#inquiry-dialog input[name="support"] >> nth=0');
  };
  await open();
  await fillValid();

  const messageFor = async (handler) => {
    await page.unroute('**/get-involved').catch(() => {});
    await page.route('**/get-involved', (route) => (route.request().method() === 'POST' ? handler(route) : route.continue()));
    // The message element stays after a failure, so remove the last one first: otherwise
    // the wait below would succeed at once and read the PREVIOUS case's text.
    await page.evaluate(() => { const old = document.querySelector('[data-send-error]'); if (old) old.remove(); });
    await page.click('#inquiry-dialog button[type=submit]');
    await page.waitForSelector('[data-send-error]');
    const text = await page.textContent('[data-send-error]');
    const enabled = await page.isEnabled('#inquiry-dialog button[type=submit]');
    return { text, enabled };
  };
  const limited = await messageFor((route) => route.fulfill({ status: 429, contentType: 'text/plain', body: "You've sent several messages. Please try again in an hour or email us." }));
  t.check('a rate limit says so, in the server\'s own words', /You've sent several messages\. Please try again in an hour or email us\./.test(limited.text), limited.text);
  t.check('...and does not blame the connection', !/connection/i.test(limited.text));
  const broken = await messageFor((route) => route.fulfill({ status: 500, contentType: 'text/html', body: '<h1>Something went wrong</h1>' }));
  t.check('a server error says the server failed and nothing was sent', /went wrong on our side/.test(broken.text) && /not sent/.test(broken.text) && !/connection/i.test(broken.text), broken.text);
  const refused = await messageFor((route) => route.fulfill({ status: 403, contentType: 'text/html', body: 'no' }));
  t.check('a refused form says it was not accepted', /not accepted/.test(refused.text), refused.text);
  const offline = await messageFor((route) => route.abort('connectionfailed'));
  t.check('no connection says so', /Check your connection/.test(offline.text), offline.text);
  t.check('each case offers a way to reach the office and lets the visitor try again', offline.enabled && (await page.locator('[data-send-error] a[href="/contact"]').count()) === 1);
  t.check('the four messages are all different', new Set([limited.text, broken.text, refused.text, offline.text]).size === 4);
  await page.unroute('**/get-involved');

  // --- asking before discarding typed text
  const dialogs = [];
  let answer = false;
  page.on('dialog', async (d) => { dialogs.push(d.message()); if (answer) await d.accept(); else await d.dismiss(); });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  t.check('Escape with typed text asks first, and "cancel" keeps the pop-up open', dialogs.length === 1 && /lose it/.test(dialogs[0]) && (await page.locator('#inquiry-dialog[open]').count()) === 1, dialogs.join('|'));
  await page.click('#inquiry-dialog [data-inquiry-close]');
  await page.waitForTimeout(200);
  t.check('the Close button asks too', dialogs.length === 2 && (await page.locator('#inquiry-dialog[open]').count()) === 1);
  await page.mouse.click(5, 5); // outside the dialog
  await page.waitForTimeout(200);
  t.check('a click outside asks too', dialogs.length === 3 && (await page.locator('#inquiry-dialog[open]').count()) === 1);
  answer = true;
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  t.check('answering OK closes it', (await page.locator('#inquiry-dialog[open]').count()) === 0 && dialogs.length === 4);
  // An untouched form closes without asking.
  await open();
  const asked = dialogs.length;
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  t.check('a form with nothing typed closes without asking', dialogs.length === asked && (await page.locator('#inquiry-dialog[open]').count()) === 0);

  // --- the skip link is visible above the sticky top bar
  const fresh = await context.newPage();
  await fresh.goto(`${base}/about`, { waitUntil: 'domcontentloaded' });
  await fresh.keyboard.press('Tab');
  const skip = await fresh.evaluate(() => {
    const el = document.activeElement;
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { focused: el.className, visible: r.top >= 0 && r.height > 0, onTop: top === el || el.contains(top) };
  });
  t.check('the skip link takes the first Tab, is on screen and is not covered by the top bar', skip.focused.includes('skip-link') && skip.visible && skip.onTop, JSON.stringify(skip));

  // --- the Info menu's expanded state
  const toggle = fresh.locator('.menu-toggle');
  t.check('the Info menu starts collapsed', (await toggle.getAttribute('aria-expanded')) === 'false');
  await fresh.hover('.has-menu');
  await fresh.waitForTimeout(150);
  t.check('while the pointer opens it, it is announced as expanded', (await toggle.getAttribute('aria-expanded')) === 'true');
  await fresh.mouse.move(600, 600);
  await fresh.waitForTimeout(150);
  t.check('...and collapsed again when the pointer leaves', (await toggle.getAttribute('aria-expanded')) === 'false');
  await fresh.focus('.has-menu > a');
  await fresh.keyboard.press('Tab'); // onto the toggle button, still inside the menu
  await fresh.waitForTimeout(150);
  t.check('tabbing into the menu announces it as expanded', (await toggle.getAttribute('aria-expanded')) === 'true');
  await fresh.keyboard.press('Escape');
  await fresh.waitForTimeout(150);
  t.check('Escape collapses it', (await toggle.getAttribute('aria-expanded')) === 'false');

  // --- the partners strip pause button (Home)
  const pause = page.locator('[data-partner-pause]');
  t.check('the pause button is shown when scripts run', await pause.isVisible());
  await pause.click();
  t.check('pressing it pauses (pressed, and offers to resume)', (await pause.getAttribute('aria-pressed')) === 'true' && /Resume/.test(await pause.getAttribute('aria-label')));
  await pause.click();
  t.check('pressing it again resumes', (await pause.getAttribute('aria-pressed')) === 'false' && /Pause/.test(await pause.getAttribute('aria-label')) && /Pause/.test(await pause.getAttribute('title')));

  // --- Escape closes a map pin's modal (v0.5: it replaced the small map pop-up) and returns focus to the pin
  const project = (await sql("select p.id from core.project p where p.is_active and p.latitude is not null limit 1"))[0];
  const map = await context.newPage();
  await map.goto(`${base}/impact?project=${project.id}`, { waitUntil: 'domcontentloaded' });
  await map.waitForSelector('#pin-dialog[open]', { timeout: 15000 });
  await map.keyboard.press('Escape');
  await map.waitForTimeout(300);
  const after = await map.evaluate(() => ({ open: document.querySelectorAll('#pin-dialog[open]').length, focus: document.activeElement.className }));
  t.check('Escape closes the pin modal', after.open === 0, JSON.stringify(after));
  t.check('...and focus is back on the pin', /leaflet-marker-icon/.test(after.focus), after.focus);
  const pin = await map.locator('.leaflet-marker-icon').first().boundingBox();
  t.check('map pins are at least 24 by 24 pixels', pin.width >= 24 && pin.height >= 24, `${pin.width}x${pin.height}`);

  // --- Impact without JavaScript: the list is shown, no "needs JavaScript" line
  const noJs = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1000, height: 800 } });
  const plain = await noJs.newPage();
  await plain.goto(`${base}/impact`, { waitUntil: 'domcontentloaded' });
  const listText = await plain.textContent('#map');
  t.check('without JavaScript the map box lists the places and has no "needs JavaScript" line', /Project|Business/.test(listText) && !/needs JavaScript/i.test(listText) && (await plain.locator('#map .map-list li').count()) > 0);
  await noJs.close();
});
