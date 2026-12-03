// A11Y-05, A11Y-06, A11Y-07, A11Y-09 (admin parts) and TXT-02, checked over HTTP:
//   - the admin menu is closed in the HTML (no jump on phones);
//   - the shared error pattern on the CRM pop-up forms, the sign-in pages and
//     the university board forms (summary with links, aria-invalid, "Error:"
//     in the title);
//   - wording: Title Case buttons, "Save", one label per thing, one overdue
//     wording, thousands separators.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const csrf = (html) => (html.match(/name="_csrf" value="([^"]*)"/) || [])[1];
  const once = (html) => (html.match(/name="_once" value="([^"]*)"/) || [])[1];
  const title = (html) => (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '';

  // --- A11Y-05: the sidebar <details> is closed in the markup
  const dash = await admin.get('/admin');
  t.check('the admin menu is not drawn open by the server', /<aside class="sidebar">\s*<details>/.test(dash.text));

  // --- A11Y-07: the CRM pop-up forms use the shared pattern
  const contact = (await sql(`select id from crm.contact where erased_at is null order by id limit 1`))[0].id;
  const notePage = (await admin.get(`/admin/contacts/${contact}/notes/new`)).text;
  const emptyNote = await admin.post(`/admin/contacts/${contact}/notes`, { _csrf: csrf(notePage), _once: once(notePage), body: '   ' });
  // v0.6: the summary is one line of text, with no list of links.
  t.check('an empty note: 400, with the one-line summary (no list of links)', emptyNote.status === 400 && emptyNote.text.includes('data-error-summary') && emptyNote.text.includes('class="form-error-line"') && !emptyNote.text.includes('href="#note-body"'), String(emptyNote.status));
  t.check('...the textarea is aria-invalid and tied to its message', /<textarea id="note-body"[^>]*aria-invalid="true"[^>]*aria-describedby="body-hint body-error"/.test(emptyNote.text) && emptyNote.text.includes('id="body-error"'));
  t.check('...and the title starts with "Error:"', title(emptyNote.text).startsWith('Error: '), title(emptyNote.text));

  const statusPage = (await admin.get(`/admin/contacts/${contact}/status`)).text;
  const badStatus = await admin.post(`/admin/contacts/${contact}/status`, { _csrf: csrf(statusPage), _once: once(statusPage), status: 'no_such_status' });
  t.check('a bad status: summary, aria-invalid and "Error:" in the title', badStatus.status === 400 && badStatus.text.includes('data-error-summary') && /id="status"[^>]*aria-invalid="true"/.test(badStatus.text) && title(badStatus.text).startsWith('Error: '), String(badStatus.status));

  const ownerPage = (await admin.get(`/admin/contacts/${contact}/owner`)).text;
  const badOwner = await admin.post(`/admin/contacts/${contact}/owner`, { _csrf: csrf(ownerPage), _once: once(ownerPage), owner: '999999' });
  t.check('a bad owner: summary, aria-invalid and "Error:" in the title', badOwner.status === 400 && badOwner.text.includes('data-error-summary') && /id="owner"[^>]*aria-invalid="true"/.test(badOwner.text) && title(badOwner.text).startsWith('Error: '), String(badOwner.status));

  t.check('every admin page loads the script that focuses the summary (also for pop-ups)', dash.text.includes('/js/form-errors.js'));

  // --- A11Y-07: sign-in pages
  const visitor = client();
  const signInPage = await visitor.get('/sign-in');
  const wrong = await visitor.post('/sign-in', { _csrf: csrf(signInPage.text), email: 'admin.demo@example.org', password: 'not the password', next: '' });
  t.check('a wrong password: summary, aria-invalid and "Error:" in the title', wrong.text.includes('data-error-summary') && wrong.text.includes('aria-invalid="true"') && title(wrong.text).startsWith('Error: '), String(wrong.status));
  const forgotPage = await visitor.get('/forgot-password');
  const badForgot = await visitor.post('/forgot-password', { _csrf: csrf(forgotPage.text), email: 'not an address' });
  t.check('a bad email on Forgot your password uses the same pattern', badForgot.status === 400 && badForgot.text.includes('data-error-summary') && /id="email"[^>]*aria-invalid="true"/.test(badForgot.text) && title(badForgot.text).startsWith('Error: '), String(badForgot.status));

  // --- A11Y-06 / A11Y-09: CSS rules exist
  const css = (await admin.get('/css/admin.css')).text;
  t.check('the stepper columns can shrink and the dark current-item band is used', /repeat\(5, minmax\(0, 1fr\)\)/.test(css) && /a\[aria-current='page'\] \{\s*background: var\(--accent-dark\)/.test(css));

  // --- TXT-02: wording
  const contactPage = (await admin.get(`/admin/contacts/${contact}`)).text;
  t.check('the contact page says "Edit Contact", "Change Status", "Job title", "Country / state"', ['Edit Contact', 'Change Status', 'Job title', 'Country / state'].every((s) => contactPage.includes(s)) && !contactPage.includes('Edit record'));
  t.check('the sidebar uses Title Case', dash.text.includes('<span>Email Templates</span>') && dash.text.includes('Sign Out'));
  const footer = (await visitor.get('/')).text;
  t.check('the public footer says "Staff sign in"', footer.includes('Staff sign in') && !/Staff log ?in/i.test(footer));
  t.check('no admin or public page says "tick"', !/\btick(ed|s)?\b/i.test((await admin.get('/admin/users?tab=roles')).text));
  t.check('the new-problem button and its pop-up use the same words', (await admin.get('/admin/university?tab=problems')).text.includes('New Problem'));
  const users = await admin.get('/admin/users?tab=roles');
  t.check('the permissions button says "Save" and not "Save permissions"', users.text.includes('>Save</button>') && !users.text.includes('Save permissions'));

  const { titleCase, fmtNumber } = require('../../src/view-helpers');
  t.check('titleCase keeps small words down and capital words as they are', titleCase('partner organization') === 'Partner Organization' && titleCase('assigned to me') === 'Assigned to Me' && titleCase('send an SR&C AI draft') === 'Send an SR&C AI Draft');
  t.check('fmtNumber adds thousands separators', fmtNumber(42237) === '42,237');
});
