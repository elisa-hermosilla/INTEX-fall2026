// A11Y-01 (WCAG 2.1.2): the keyboard can leave the visual editor, on a full
// page and inside a pop-up. A11Y-08: the editing area has a role and an
// accessible name taken from its visible label, and shows a focus outline.
//
// Keyboard only: no clicks except the one that puts focus into the editor.
// Before the fix Tab and Shift+Tab stayed inside the editing area (17 presses
// on a page, 35 in a pop-up) and Save, Publish and the X were unreachable.

const t = require('./lib')(__filename);

t.run(async ({ base, launch, sql, helpers, PASSWORD }) => {
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await helpers.signIn(page, base, 'admin.demo@example.org', PASSWORD);

  // What has focus right now: its tag, visible text or label, and whether it is inside an editing area.
  const focused = () => page.evaluate(() => {
    const el = document.activeElement;
    return {
      tag: el.tagName.toLowerCase(),
      name: (el.getAttribute('aria-label') || el.innerText || el.value || '').trim().slice(0, 40),
      inEditor: Boolean(el.closest('.toastui-editor-ww-container')),
      inDialog: Boolean(el.closest('dialog')),
    };
  });
  // Presses Tab until `stop(focus)` is true; returns how many presses it took and every stop on the way.
  async function tabUntil(stop, key = 'Tab', limit = 40) {
    const seen = [];
    for (let i = 1; i <= limit; i += 1) {
      await page.keyboard.press(key);
      const f = await focused();
      seen.push(f.name || f.tag);
      if (stop(f)) return { presses: i, seen };
    }
    return { presses: Infinity, seen };
  }

  // ------------------------------------------------------------ a full page
  const homeId = (await sql(`select id from cms.page where slug = 'home'`))[0].id;
  await page.goto(`${base}/admin/site/page/${homeId}/hero`);
  await page.waitForSelector('.toastui-editor-ww-container [contenteditable="true"]');

  // A11Y-08: role, name and focus outline.
  const surface = page.locator('.rich-editor [data-rich-surface]').first();
  t.check('the editing area has the textbox role', (await surface.getAttribute('role')) === 'textbox');
  const named = await page.evaluate(() => {
    const el = document.querySelector('[data-rich-surface]');
    const label = document.getElementById(el.getAttribute('aria-labelledby'));
    return { labelText: label ? label.textContent.trim() : '', forAttr: label ? label.getAttribute('for') : '' };
  });
  t.check('its name comes from the field\'s visible label (aria-labelledby)', named.labelText.startsWith('Opening text') && named.forAttr === 'f_hero_intro', JSON.stringify(named));
  await surface.click();
  const outline = await page.evaluate(() => {
    const ui = document.querySelector('.toastui-editor-defaultUI');
    const s = getComputedStyle(ui);
    return `${s.outlineStyle} ${s.outlineWidth}`;
  });
  t.check('the editor shows a focus outline when focused', /solid [1-9]/.test(outline), outline);

  // Make an edit so the "unsaved changes" bar (with Save Draft) appears.
  await page.keyboard.type(' typed');
  await page.waitForSelector('[data-unsaved-bar]:not([hidden])');

  const out = await tabUntil((f) => !f.inEditor);
  t.check('Tab leaves the editing area on the first press', out.presses === 1, `${out.presses} presses, landed on ${out.seen.join(' > ')}`);
  const toSave = await tabUntil((f) => f.tag === 'button' && /Save Draft/.test(f.name));
  t.check('Tab reaches the Save Draft button', toSave.presses < 20, `${toSave.presses} presses: ${toSave.seen.join(' > ')}`);

  // Back into the editor, then Shift+Tab out again.
  await surface.click();
  const back = await tabUntil((f) => !f.inEditor, 'Shift+Tab');
  t.check('Shift+Tab leaves the editing area on the first press', back.presses === 1, `${back.presses} presses`);

  // The toolbar's "more" button (shown when the toolbar is too narrow for every button) has a name.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.waitForTimeout(300);
  const more = await page.evaluate(() => [...document.querySelectorAll('.toastui-editor-toolbar-icons.more')].map((b) => b.getAttribute('aria-label')));
  t.check('the toolbar "more" button, when it shows, has an accessible name', more.every((name) => Boolean(name)), `${more.length} shown: ${more.join(', ')}`);
  await page.setViewportSize({ width: 1280, height: 900 });

  // ------------------------------------------------------------ a pop-up
  await page.goto(`${base}/admin/university?tab=problems`);
  await page.click('a:has-text("New Problem")');
  await page.waitForSelector('dialog[open] .toastui-editor-ww-container [contenteditable="true"]');
  await page.locator('dialog[open] .rich-editor [data-rich-surface]').first().click();
  const popup = await tabUntil((f) => f.tag === 'button' && /Create Problem/.test(f.name));
  t.check('in a pop-up, Tab leaves the editor and reaches the Create button', popup.presses < 20, `${popup.presses} presses: ${popup.seen.join(' > ')}`);
  const toClose = await tabUntil((f) => f.name === 'Close');
  t.check('...and then the X (Close) button, still inside the pop-up', toClose.presses < 20 && (await focused()).inDialog, `${toClose.presses} presses: ${toClose.seen.join(' > ')}`);
});
