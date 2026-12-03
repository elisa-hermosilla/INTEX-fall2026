// v0.6: the lighter form errors, the Contact page's thank-you pop-up, and the
// thank-you without its two links.
//
//   - A form with problems shows ONE short red line (no box, no list), marks
//     each field (red border, aria-invalid, a short message tied to it), and
//     focus goes to the first marked field.
//   - Changing a field clears its red state; the line goes with the last one.
//   - The Contact form is sent in the background: thank-you in the pop-up,
//     problems on the form itself, a second message without reloading.
//   - Everything still works with JavaScript off.

const t = require('./lib')(__filename);

// WCAG contrast ratio of two #RRGGBB or rgb() colors.
function contrast(a, b) {
  const lum = (c) => {
    const [r, g, bl] = (c.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

t.run(async ({ launch, base, client, signIn, sql }) => {
  const helpers = require('../../src/view-helpers');

  // ---------- the wording rules
  t.check('all problems are empty required fields: "Please fill out all required fields."', helpers.errorLine({ name: 'Enter your name.', email: 'Enter your email address.', consent: 'Check the box to agree to be contacted about this inquiry.' }) === 'Please fill out all required fields.');
  t.check('one problem: that problem itself', helpers.errorLine({ email: 'Enter a valid email address.' }) === 'Enter a valid email address.');
  t.check('a mix: "Please fix the fields marked in red."', helpers.errorLine({ name: 'Enter your name.', email: 'Enter a valid email address.' }) === 'Please fix the fields marked in red.');
  t.check('no problems: no line', helpers.errorLine({}) === '' && helpers.errorLine(undefined) === '');
  t.check('an empty required field is marked "Required"', helpers.shortError('Enter your name.') === 'Required' && helpers.shortError('Choose at least one role.') === 'Required');
  t.check('a wrong value keeps what is wrong, in a few words', helpers.shortError('Enter a valid email address, such as name@example.org.') === 'Enter a valid email address' && helpers.shortError('Keep your name under 200 characters (it has 250).') === 'Keep your name under 200 characters');

  // ---------- without JavaScript: the server renders the line and the marks
  const visitor = client();
  const empty = await visitor.post('/contact', { name: '', email: '', message: '', consent: '' });
  t.check('an empty Contact form comes back as 422', empty.status === 422, String(empty.status));
  t.check('...with the one line, and no boxed list', empty.text.includes('class="form-error-line"') && empty.text.includes('Please fill out all required fields.') && !empty.text.includes('class="error-summary"') && !/data-error-summary[\s\S]{0,300}<ul>/.test(empty.text));
  t.check('...each field marked: wrapper class, aria-invalid, short message tied by aria-describedby', /class="field has-error"[\s\S]{0,200}id="contact-name"[^>]*aria-invalid="true"[^>]*aria-describedby="name-error"/.test(empty.text) && /id="name-error"[^>]*>Required</.test(empty.text));
  t.check('...and "Error:" in the page title', empty.text.includes('<title>Error: Contact'));
  const mixed = await visitor.post('/contact', { name: 'Ana', email: 'not-an-email', message: '', consent: 'yes' });
  t.check('a mix of problems says "Please fix the fields marked in red."', mixed.text.includes('Please fix the fields marked in red.'));
  const one = await visitor.post('/contact', { name: 'Ana', email: 'not-an-email', message: 'Hello there', consent: 'yes' });
  t.check('one problem is named on the line', /form-error-line[\s\S]{0,400}email/i.test(one.text) && !one.text.includes('Please fix the fields'), (/<span>([^<]*)<\/span><\/p>/.exec(one.text) || [])[1]);

  const thanksPage = (await visitor.get('/contact/thanks')).text;
  t.check('the thank-you page keeps Back to Home and drops the two links', thanksPage.includes('Back to Home') && !thanksPage.includes('See Our Results') && !thanksPage.includes('Contact the Office'));
  const inquiryThanks = (await visitor.get('/get-involved/thanks')).text;
  t.check('...on the inquiry thank-you page too', inquiryThanks.includes('Back to Home') && !inquiryThanks.includes('See Our Results') && !inquiryThanks.includes('Contact the Office'));

  // An admin form and a sign-in form use the same partial.
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const newUser = await admin.submit('/admin/users', { first_name: '', last_name: '', email: '', setup: 'invite' }, '/admin/users/new');
  t.check('an admin form with problems shows the one line and marked fields', newUser.text.includes('class="form-error-line"') && /id="first_name"[^>]*aria-invalid="true"/.test(newUser.text) && !newUser.text.includes('class="error-summary"'), String(newUser.status));
  const badSignIn = await client().submit('/sign-in', { email: 'admin.demo@example.org', password: 'wrong-password-here' }, '/sign-in');
  t.check('a failed sign-in shows the one line with its one problem', badSignIn.text.includes('class="form-error-line"') && !badSignIn.text.includes('Please fix'), String(badSignIn.status));

  // ---------- in the browser
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const messages = () => sql(`select count(*)::int n from crm.inquiry i join crm.contact c on c.id = i.contact_id where c.email = 'popup.contact@example.org'`);

  await page.goto(`${base}/contact`);
  await page.click('form[data-background-form] button[type=submit]');
  await page.waitForSelector('[data-background-area] [data-error-summary]');
  t.check('with JavaScript the problems show on the Contact form itself, on the same page', page.url().endsWith('/contact') && !(await page.locator('#inquiry-dialog').evaluate((d) => d.open)));
  t.check('focus is on the first field with a problem', (await page.evaluate(() => document.activeElement.id)) === 'contact-name');
  const colors = await page.evaluate(() => {
    const line = document.querySelector('.form-error-line');
    const input = document.getElementById('contact-name');
    const label = document.querySelector('label[for="contact-name"]');
    const card = line.closest('.card');
    return { line: getComputedStyle(line).color, border: getComputedStyle(input).borderTopColor, label: getComputedStyle(label).color, card: getComputedStyle(card).backgroundColor, page: getComputedStyle(document.body).backgroundColor, box: getComputedStyle(line).borderTopWidth, hasList: Boolean(line.querySelector('ul, a')), icon: Boolean(line.querySelector('svg')) };
  });
  t.check('the line is red text with an icon: no box, no list, no links', colors.box === '0px' && !colors.hasList && colors.icon, JSON.stringify(colors));
  t.check('the field has a red border and a red label', colors.border === colors.line && colors.label === colors.line, JSON.stringify(colors));
  const onCard = contrast(colors.line, colors.card);
  const onPage = contrast(colors.line, colors.page);
  t.check('the red passes AA contrast on white and on the page background', onCard >= 4.5 && onPage >= 4.5, `${onCard.toFixed(1)}:1 on the card, ${onPage.toFixed(1)}:1 on the page`);

  // Fixing a field clears it at once.
  await page.fill('#contact-name', 'Popup Contact');
  t.check('typing in a field clears its red state', await page.evaluate(() => !document.getElementById('contact-name').hasAttribute('aria-invalid') && !document.getElementById('name-error') && !document.getElementById('contact-name').closest('.field').classList.contains('has-error') && !document.getElementById('contact-name').hasAttribute('aria-describedby')));
  t.check('...while the other fields and the line stay', await page.evaluate(() => Boolean(document.querySelector('[data-error-summary]')) && document.getElementById('contact-email').getAttribute('aria-invalid') === 'true'));
  await page.fill('#contact-email', 'popup.contact@example.org');
  await page.fill('#contact-message', 'A first message from the Contact page.');
  await page.check('#contact-consent');
  t.check('when the last field is fixed the line goes too', await page.evaluate(() => !document.querySelector('[data-error-summary]') && !document.querySelector('[data-background-area] [aria-invalid="true"]')));

  // Send: thank-you in the pop-up.
  await page.click('form[data-background-form] button[type=submit]');
  await page.waitForSelector('#inquiry-dialog[open] [data-inquiry-done]');
  const done = await page.evaluate(() => {
    const d = document.getElementById('inquiry-dialog');
    return { heading: d.querySelector('h2').textContent.trim(), focused: document.activeElement === d.querySelector('h2'), steps: d.querySelectorAll('.next-steps li').length, links: d.querySelectorAll('a').length, buttons: [...d.querySelectorAll('[data-inquiry-done] button')].map((b) => b.textContent.trim()) };
  });
  t.check('the thank-you shows in the pop-up with the Contact wording and its two steps', done.heading === 'Thank you. Your message is on its way.' && done.steps === 2 && page.url().endsWith('/contact'), JSON.stringify(done));
  t.check('focus is on the pop-up heading', done.focused);
  t.check('the pop-up has no links, only Close', done.links === 0 && done.buttons.join() === 'Close', JSON.stringify(done));
  t.check('the form was emptied', await page.evaluate(() => document.getElementById('contact-name').value === '' && document.getElementById('contact-message').value === '' && !document.getElementById('contact-consent').checked));
  await page.click('#inquiry-dialog [data-inquiry-close]');
  await page.waitForFunction(() => document.activeElement && document.activeElement.matches('form[data-background-form] button[type=submit]'), null, { timeout: 3000 }).catch(() => {});
  t.check('closing returns focus to Send Now', await page.evaluate(() => document.activeElement && document.activeElement.textContent.trim() === 'Send Now' && !document.activeElement.disabled));
  t.check('one message was saved', (await messages())[0].n === 1, String((await messages())[0].n));

  // A second message without reloading: the one-time token was renewed.
  await page.fill('#contact-name', 'Popup Contact');
  await page.fill('#contact-email', 'popup.contact@example.org');
  await page.fill('#contact-message', 'A second, different message from the same page.');
  await page.check('#contact-consent');
  await page.click('form[data-background-form] button[type=submit]');
  await page.waitForSelector('#inquiry-dialog[open] [data-inquiry-done]');
  t.check('a second message can be sent without reloading', (await messages())[0].n === 2, String((await messages())[0].n));
  await page.keyboard.press('Escape');

  // The inquiry pop-up: same line, focus on the first marked field, no links on its thank-you.
  await page.goto(`${base}/get-involved`);
  await page.click('a[data-inquiry-open]');
  await page.waitForSelector('#inquiry-dialog[open] form[data-inquiry-form]');
  await page.click('#inquiry-dialog form button[type=submit]');
  await page.waitForSelector('#inquiry-dialog [data-error-summary]');
  const popup = await page.evaluate(() => {
    const d = document.getElementById('inquiry-dialog');
    const line = d.querySelector('[data-error-summary]');
    const first = d.querySelector('[aria-invalid="true"], .has-error input, .has-error select, .has-error textarea');
    return { text: line.textContent.trim(), list: Boolean(line.querySelector('ul, a')), focusOnFirst: document.activeElement === first, focused: document.activeElement.id };
  });
  t.check('the inquiry pop-up shows the one line', !popup.list && popup.text.length > 0 && popup.text.length < 60, JSON.stringify(popup));
  t.check('...and focus is on its first field with a problem', popup.focusOnFirst, popup.focused);
  await context.close();

  // ---------- JavaScript off: the Contact form still works, on its thank-you page
  const plain = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
  const noJs = await plain.newPage();
  await noJs.goto(`${base}/contact`);
  await noJs.click('form[data-background-form] button[type=submit]');
  await noJs.waitForSelector('.form-error-line');
  t.check('with JavaScript off the line and the marked fields are in the page', (await noJs.locator('[aria-invalid="true"]').count()) >= 3 && (await noJs.locator('.field-error').count()) >= 3);
  await noJs.fill('#contact-name', 'Plain Contact');
  await noJs.fill('#contact-email', 'plain.contact@example.org');
  await noJs.fill('#contact-message', 'A message sent with JavaScript off.');
  await noJs.check('#contact-consent');
  await noJs.click('form[data-background-form] button[type=submit]');
  await noJs.waitForURL('**/contact/thanks');
  t.check('with JavaScript off the form goes to the thank-you page', (await noJs.locator('h1').textContent()).includes('Your message is on its way'));
  await plain.close();
});
