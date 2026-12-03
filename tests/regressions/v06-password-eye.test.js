// v0.6: every password field has a "show password" eye button.
//
// It is a real button that never submits, has a name that says what it does,
// aria-pressed, a 44 px target, keeps the caret and focus in the field,
// leaves autocomplete alone, and the field goes back to hidden on submit.
// Without JavaScript there is no button.

const t = require('./lib')(__filename);

t.run(async ({ launch, base, sql }) => {
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${base}/sign-in`);
  const eye = page.locator('[data-password-toggle]');
  await eye.waitFor({ state: 'visible' });

  const about = await eye.evaluate((b) => ({ type: b.type, label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), box: b.getBoundingClientRect().toJSON(), field: document.getElementById('password').getBoundingClientRect().toJSON(), tab: b.tabIndex }));
  t.check('the eye is a button of type "button" named "Show password", not pressed', about.type === 'button' && about.label === 'Show password' && about.pressed === 'false', JSON.stringify(about));
  t.check('it is at least 44 by 44 px and reachable by keyboard', about.box.width >= 44 && about.box.height >= 44 && about.tab === 0, `${about.box.width} x ${about.box.height}`);
  t.check('it sits inside the field, on the right', about.box.right <= about.field.right + 1 && about.box.left > about.field.left + about.field.width / 2 && about.box.top >= about.field.top - 1 && about.box.bottom <= about.field.bottom + 1, JSON.stringify({ eye: about.box, field: about.field }));

  await page.fill('#password', 'correct horse battery');
  await page.evaluate(() => document.getElementById('password').setSelectionRange(7, 7));
  await eye.click();
  let now = await page.evaluate(() => { const i = document.getElementById('password'); const b = document.querySelector('[data-password-toggle]'); return { type: i.type, value: i.value, focused: document.activeElement === i, caret: i.selectionStart, label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), auto: i.autocomplete, shownIcon: getComputedStyle(b.querySelector('.when-shown')).display !== 'none', hiddenIcon: getComputedStyle(b.querySelector('.when-hidden')).display !== 'none', url: location.pathname }; });
  t.check('clicking shows the password and does not submit the form', now.type === 'text' && now.value === 'correct horse battery' && now.url === '/sign-in', JSON.stringify(now));
  t.check('the button now says "Hide password" and is pressed, with the crossed eye', now.label === 'Hide password' && now.pressed === 'true' && now.shownIcon && !now.hiddenIcon, JSON.stringify(now));
  t.check('focus and the caret stay in the field', now.focused && now.caret === 7, `focused ${now.focused}, caret ${now.caret}`);
  t.check('autocomplete is unchanged', now.auto === 'current-password', now.auto);

  // Keyboard: Tab from the field reaches the eye; Space toggles it.
  await page.focus('#password');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  now = await page.evaluate(() => ({ type: document.getElementById('password').type, pressed: document.querySelector('[data-password-toggle]').getAttribute('aria-pressed') }));
  t.check('the keyboard works: Tab to the eye, Space hides it again', now.type === 'password' && now.pressed === 'false', JSON.stringify(now));

  // Shown, then submitted: the field is hidden again before the form goes.
  await eye.click();
  await page.fill('#email', 'admin.demo@example.org');
  const typeAtSubmit = page.evaluate(() => new Promise((resolve) => { document.querySelector('form').addEventListener('submit', () => resolve(document.getElementById('password').type)); }));
  await page.click('form button[type=submit]');
  t.check('the field is hidden again when the form is submitted', (await typeAtSubmit) === 'password');
  await page.waitForLoadState('load');
  t.check('...and a wrong password comes back with the eye still there', (await page.locator('[data-password-toggle]').count()) === 1);

  // Set password: both fields have their own eye.
  const accounts = require('../../src/services/accounts');
  const viewer = (await sql(`select id from core.staff_user where email = 'viewer.demo@example.org'`))[0];
  const token = accounts.randomToken();
  await sql(`insert into core.user_invite (user_id, purpose, token_hash, expires_at) values (?, 'invite', ?, now() + interval '1 hour')`, [viewer.id, accounts.hashToken(token)]);
  await page.goto(`${base}/invite/${token}`);
  await page.locator('[data-password-toggle][aria-controls="password"]').waitFor({ state: 'visible' });
  t.check('the set-password page has an eye on both fields', (await page.locator('[data-password-toggle]:visible').count()) === 2);
  await page.fill('#confirm', 'abc');
  await page.click('[data-password-toggle][aria-controls="confirm"]');
  t.check('each eye controls only its own field', await page.evaluate(() => document.getElementById('confirm').type === 'text' && document.getElementById('password').type === 'password'));
  await context.close();

  const plain = await browser.newContext({ javaScriptEnabled: false });
  const noJs = await plain.newPage();
  await noJs.goto(`${base}/sign-in`);
  t.check('without JavaScript there is no eye button, and the field is an ordinary password field', (await noJs.locator('[data-password-toggle]:visible').count()) === 0 && (await noJs.locator('#password').getAttribute('type')) === 'password');
  await plain.close();
});
