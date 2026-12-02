// Browser checks for the CRM pop-ups (Area D):
//   CRM-05  a session that expires while a pop-up is open: the typed text is
//           kept, sign-in returns to the page the pop-up was opened from (never
//           a POST-only address) and the pop-up opens again with the text in it
//   CRM-08  "Draft with AI" asks before replacing typed text
//   CRM-11  Send reply asks "Send this reply?" only when there is text
//   CRM-10  Export CSV opens a pop-up with the two choices

const t = require('./lib')(__filename);

t.run(async ({ base, knex, sql, launch, PASSWORD }) => {
  const browser = await launch();
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const email = 'admin.demo@example.org';

  async function signInHere() {
    await page.fill('#email', email);
    await page.fill('#password', PASSWORD);
    await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
    if (page.url().includes('/sign-in/verify')) {
      const row = await knex('email_message').where({ email_type: 'mfa_code', to_email: email }).orderBy('id', 'desc').first();
      await page.fill('#code', row.body.match(/\d{6}/)[0]);
      await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
    }
  }
  await page.goto(`${base}/sign-in`);
  await signInHere();

  const [{ id: contactId }] = await sql(`select id from crm.contact where erased_at is null order by id limit 1`);
  const contactUrl = `${base}/admin/contacts/${contactId}`;

  // ------------------------------------------------------------------ CRM-05
  await page.goto(contactUrl);
  await page.click('a:has-text("Add note")');
  await page.waitForSelector('#admin-modal[open] textarea[name=body]');
  await page.fill('#admin-modal textarea[name=body]', 'Typed before the session expired');
  // The session ends on the server while the pop-up is open.
  await sql(`update core.sign_in set ended_at = now(), end_reason = 'revoked'`);
  await Promise.all([page.waitForURL(/\/sign-in/), page.click('#admin-modal button:has-text("Save")')]);
  const signInUrl = new URL(page.url());
  t.check('Save after expiry goes to sign-in', signInUrl.pathname === '/sign-in');
  t.check('...with "next" set to the page the pop-up was opened from, not the POST address', signInUrl.searchParams.get('next') === `/admin/contacts/${contactId}`, signInUrl.searchParams.get('next'));
  t.check('the typed text is kept in this tab', (await page.evaluate(() => window.sessionStorage.getItem('srcAdminPopupDraft') || '')).includes('Typed before the session expired'));
  await signInHere();
  t.check('after signing in the person is on the contact page', new URL(page.url()).pathname === `/admin/contacts/${contactId}`, page.url());
  await page.waitForSelector('#admin-modal[open] textarea[name=body]', { timeout: 8000 });
  t.check('the pop-up opens again with the typed text in it', (await page.inputValue('#admin-modal textarea[name=body]')) === 'Typed before the session expired');
  t.check('...with a message saying what happened', (await page.textContent('#admin-modal')).includes('You were signed out'));
  t.check('the kept text was removed from the tab once restored', (await page.evaluate(() => window.sessionStorage.getItem('srcAdminPopupDraft'))) === null);
  await Promise.all([page.waitForNavigation(), page.click('#admin-modal button:has-text("Save")')]);
  t.check('saving then works: the note was added', (await sql(`select count(*)::int n from crm.contact_note where contact_id = ? and body = 'Typed before the session expired'`, [contactId]))[0].n === 1);

  // The same for a non-pop-up form: a plain POST after expiry must not leave a POST-only address behind.
  await sql(`update core.sign_in set ended_at = now(), end_reason = 'revoked' where ended_at is null`);
  const plain = await page.evaluate(async (url) => {
    const res = await fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'body=x' });
    return { type: res.type, status: res.status };
  }, `${base}/admin/contacts/${contactId}/notes`);
  t.check('a POST after expiry is redirected (not a 404 or 500)', plain.type === 'opaqueredirect' || plain.status === 302, JSON.stringify(plain));
  await page.goto(`${base}/sign-in`);
  await signInHere();

  // ------------------------------------------------------------------ CRM-08 and the send confirm
  const [{ id: inquiryId }] = await sql(`select i.id from crm.inquiry i join crm.contact c on c.id = i.contact_id where c.erased_at is null and not i.is_spam order by i.id limit 1`);
  await page.goto(`${base}/admin/inquiries/${inquiryId}`);
  await page.click('a:has-text("Reply"), a:has-text("Open draft")');
  await page.waitForSelector('#admin-modal[open] textarea[name=body]');
  const dialogs = [];
  let answer = false;
  page.on('dialog', async (d) => { dialogs.push(d.message()); if (answer) await d.accept(); else await d.dismiss(); });
  const body = '#admin-modal textarea[name=body]';

  // Empty box + Send: no "Send this reply?" question, the server says it is empty.
  await page.fill(body, '');
  await page.click('#admin-modal button:has-text("Send reply"), #admin-modal button:has-text("Review and send")');
  await page.waitForSelector('#admin-modal :text("Write the reply before saving or sending it.")');
  t.check('Send with an empty box asks no question and says the box is empty', dialogs.length === 0, dialogs.join(' | '));

  // Text + Draft with AI: asks; "Cancel" keeps the text and makes no draft.
  await page.fill(body, 'My own words, written by hand');
  const draftsBefore = (await sql(`select count(*)::int n from crm.ai_reply_draft where inquiry_id = ?`, [inquiryId]))[0].n;
  await page.click('#admin-modal button[data-draft-ai]');
  await page.waitForTimeout(500);
  t.check('Draft with AI asks before replacing typed text', dialogs.length === 1 && /Replace the text/.test(dialogs[0]), dialogs.join(' | '));
  t.check('declining keeps the typed text', (await page.inputValue(body)) === 'My own words, written by hand');
  t.check('...and makes no draft', (await sql(`select count(*)::int n from crm.ai_reply_draft where inquiry_id = ?`, [inquiryId]))[0].n === draftsBefore);

  // Text + Send: asks "Send this reply?"; declining sends nothing.
  const sentBefore = (await sql(`select count(*)::int n from crm.email_message where email_type = 'staff_reply'`))[0].n;
  await page.click('#admin-modal button:has-text("Send reply"), #admin-modal button:has-text("Review and send")');
  await page.waitForTimeout(500);
  t.check('Send with text asks "Send this reply?"', dialogs.length === 2 && /Send this reply/.test(dialogs[1]), dialogs.join(' | '));
  t.check('declining sends nothing', (await sql(`select count(*)::int n from crm.email_message where email_type = 'staff_reply'`))[0].n === sentBefore);

  // Accepting replaces the text with a draft.
  answer = true;
  await page.click('#admin-modal button[data-draft-ai]');
  await page.waitForFunction((sel) => document.querySelector(sel).value !== 'My own words, written by hand', body);
  t.check('accepting replaces the text with the AI draft', (await sql(`select count(*)::int n from crm.ai_reply_draft where inquiry_id = ? and status = 'draft'`, [inquiryId]))[0].n === 1);
  page.removeAllListeners('dialog');

  // ------------------------------------------------------------------ CRM-10: the pop-up
  await page.goto(`${base}/admin/inquiries`);
  await page.click('a:has-text("Export CSV")');
  await page.waitForSelector('#admin-modal[open] a:has-text("Export this view")');
  const modalText = await page.textContent('#admin-modal');
  t.check('Export CSV opens a pop-up with both choices and their counts', /Export this view \(\d[\d,]* contacts?\)/.test(modalText) && /Export all contacts \(\d[\d,]* contacts?\)/.test(modalText), modalText.replace(/\s+/g, ' ').slice(0, 160));
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#admin-modal a:has-text("Export all contacts")')]);
  t.check('choosing a link downloads sr-c-contacts-YYYY-MM-DD.csv', /^sr-c-contacts-\d{4}-\d{2}-\d{2}\.csv$/.test(download.suggestedFilename()), download.suggestedFilename());
  await page.waitForFunction(() => !document.querySelector('#admin-modal[open]'), null, { timeout: 5000 });
  t.check('...and the pop-up closes', true);
});
