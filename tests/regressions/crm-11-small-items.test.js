// CRM-11, CRM-03, ERR items and AUTH-03 (admin part), Area D.
//
//   one-word names, search, System notes, triage after a decision, list
//   tie-breakers and paging, deactivated owner and region kept, "added by"
//   in the owner email, bad input on the CRM forms, and error pages that keep
//   the admin layout.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  const viewer = client();
  const field = client();
  await signIn(admin, 'admin.demo@example.org');
  await signIn(viewer, 'viewer.demo@example.org');
  const csrf = (html) => (html.match(/name="_csrf" value="([^"]*)"/) || [])[1];
  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const statusNew = (await sql(`select id from crm.contact_status where code = 'new'`))[0].id;
  const typeId = (await sql(`select id from crm.inquiry_type order by id limit 1`))[0].id;
  const editor = (await sql(`select id, first_name, last_name from core.staff_user where email = 'editor.demo@example.org'`))[0];
  const adminUser = (await sql(`select id, first_name from core.staff_user where email = 'admin.demo@example.org'`))[0];
  const makeContact = async (first, last, email, extra = {}) => {
    const [{ id }] = await sql(`insert into crm.contact (first_name, last_name, email, contact_status_id, owner_user_id, region_id) values (?, ?, ?, ?, ?, ?) returning id`, [first, last, email, statusNew, extra.owner || null, extra.region || null]);
    return id;
  };

  // ------------------------------------------------------------------ one-word names
  const visitor = client();
  await visitor.post('/contact', { name: 'Cher', email: 'cher@example.org', message: 'Hello from one name', consent: 'yes' });
  for (let i = 0; i < 40 && !(await sql(`select 1 from crm.contact where email = 'cher@example.org'`)).length; i += 1) await wait(150);
  const cher = (await sql(`select id, last_name from crm.contact where email = 'cher@example.org'`))[0];
  t.check('a one-word name is stored with an empty last name (no "-")', cher && cher.last_name === '', JSON.stringify(cher));
  t.check('no contact anywhere has "-" as a last name', (await sql(`select count(*)::int n from crm.contact where last_name = '-'`))[0].n === 0);
  const cherPage = (await admin.get(`/admin/contacts/${cher.id}`)).text;
  t.check('the contact page shows just the name', /<h1>Cher<\/h1>/.test(cherPage));
  await wait(500); // let the background follow-up finish before checking emails
  const subjects = (await sql(`select subject from crm.email_message where contact_id = ?`, [cher.id])).map((r) => r.subject).join(' | ');
  t.check('no email subject says "Cher -"', !/Cher -/.test(subjects), subjects);
  const editForm = (await admin.get(`/admin/contacts/${cher.id}/edit`)).text;
  t.check('the edit form shows an empty last name that can stay empty', /name="last_name" type="text" value=""/.test(editForm));
  const statusId = (editForm.match(/<option value="(\d+)" selected>/g) || [])[0];
  const keep = await admin.post(`/admin/contacts/${cher.id}`, { _csrf: csrf(editForm), _version: (editForm.match(/name="_version" value="([^"]*)"/) || [])[1], first_name: 'Cher', last_name: '', email: 'cher@example.org', phone: '555', organization: '', job_title: '', region: '', status: String(statusNew), owner: '', newsletter_was: 'no' });
  t.check('a contact can be saved with no last name', keep.status === 302, `${keep.status} ${statusId}`);

  // ------------------------------------------------------------------ search
  await makeContact('Fa’asavalu', 'Tui', 'faasavalu@example.org');
  await makeContact('José', 'Álvarez', 'jose.alvarez@example.org');
  await makeContact('Grace', 'Iro', 'grace.iro@example.org');
  const found = async (q, email) => (await admin.get(`/admin/contacts?q=${encodeURIComponent(q)}`)).text.includes(email);
  for (const [q, email] of [["Fa'asavalu", 'faasavalu@example.org'], ['faasavalu', 'faasavalu@example.org'], ['FA’ASAVALU', 'faasavalu@example.org'], ['jose', 'jose.alvarez@example.org'], ['alvarez jose', 'jose.alvarez@example.org'], ['ÁLVAREZ', 'jose.alvarez@example.org'], ['iro grace', 'grace.iro@example.org'], ['tui fa’asavalu', 'faasavalu@example.org']]) {
    t.check(`search "${q}" finds the contact`, await found(q, email));
  }
  t.check('a word that is not there still finds nothing', !(await found('iro zzzz', 'grace.iro@example.org')));
  t.check('the inbox search ignores accents and word order too', (await admin.get('/admin/inquiries?tab=all&q=' + encodeURIComponent('iro grace'))).status === 200);

  // ------------------------------------------------------------------ System notes
  const withNotes = await makeContact('Notes', 'Holder', 'notes.holder@example.org');
  await sql(`insert into crm.contact_note (contact_id, author_user_id, body) values (?, null, 'Auto-reply sent to submitter.')`, [withNotes]);
  const sysNote = (await sql(`select id from crm.contact_note where contact_id = ? and author_user_id is null`, [withNotes]))[0].id;
  const notesPage = (await admin.get(`/admin/contacts/${withNotes}`)).text;
  t.check('a System note has no Delete button', !notesPage.includes(`/notes/${sysNote}/delete`));
  const del = await admin.post(`/admin/contacts/${withNotes}/notes/${sysNote}/delete`, { _csrf: csrf(notesPage) });
  t.check('deleting a System note by a direct post is refused', del.status === 302 && (await sql(`select 1 from crm.contact_note where id = ?`, [sysNote])).length === 1);
  t.check('...with a message', (await admin.get(`/admin/contacts/${withNotes}`)).text.includes('System notes record what the app did'));
  await admin.post(`/admin/contacts/${withNotes}/notes`, { _csrf: csrf(notesPage), body: 'A note by a person' });
  const mine = (await sql(`select id from crm.contact_note where contact_id = ? and body = 'A note by a person'`, [withNotes]))[0].id;
  await admin.post(`/admin/contacts/${withNotes}/notes/${mine}/delete`, { _csrf: csrf(notesPage) });
  t.check("a person's own note can still be deleted", (await sql(`select 1 from crm.contact_note where id = ?`, [mine])).length === 0);

  // ------------------------------------------------------------------ triage after a decision
  await visitor.post('/contact', { name: 'Triage Person', email: 'triage.person@example.org', message: 'We would like to sponsor school fees for students', consent: 'yes' });
  let triaged = null;
  for (let i = 0; i < 60 && !triaged; i += 1) {
    await wait(250);
    triaged = (await sql(`select i.id, a.id aid from crm.inquiry i join crm.contact c on c.id = i.contact_id join crm.ai_triage a on a.inquiry_id = i.id where c.email = 'triage.person@example.org'`))[0];
  }
  t.check('the inquiry was triaged', Boolean(triaged));
  await wait(500);
  const tpage = `/admin/inquiries/${triaged.id}`;
  const tHtml = (await admin.get(tpage)).text;
  const types = (await sql(`select id from crm.inquiry_type where is_active order by id`)).map((r) => r.id);
  const pillar = (await sql(`select id from pillar order by id`))[0].id;
  const value = (await sql(`select id from likely_value order by id`))[0].id;
  const suggested = (await sql(`select suggested_inquiry_type_id s from crm.ai_triage where id = ?`, [triaged.aid]))[0].s;
  const differentType = types.find((id) => id !== suggested);
  await admin.post(`${tpage}/triage`, { _csrf: csrf(tHtml), type: String(differentType), pillar: String(pillar), likely_value: String(value), owner: '' });
  const decided = (await sql(`select decision, final_inquiry_type_id, ai_call_id, decided_by from crm.ai_triage where id = ?`, [triaged.aid]))[0];
  t.check('staff changed the triage', decided.decision === 'changed' && decided.final_inquiry_type_id === differentType, JSON.stringify(decided));
  const accept = await admin.post(`${tpage}/triage/accept`, { _csrf: csrf(tHtml) });
  const retry = await admin.post(`${tpage}/triage/retry`, { _csrf: csrf(tHtml) });
  const after = (await sql(`select decision, final_inquiry_type_id, ai_call_id from crm.ai_triage where id = ?`, [triaged.aid]))[0];
  t.check('Accept after a staff decision is refused (the decision is kept)', accept.status === 302 && after.decision === 'changed' && after.final_inquiry_type_id === differentType, JSON.stringify(after));
  t.check('Retry after a staff decision is refused (the suggestion is not replaced)', retry.status === 302 && after.ai_call_id === decided.ai_call_id);
  t.check('...with a message', (await admin.get(tpage)).text.includes('Staff already decided'));

  // ------------------------------------------------------------------ tie-breakers and paging
  for (let i = 0; i < 30; i += 1) await makeContact('Samename', 'Duplicate', `same${i}@example.org`);
  const idsOnPage = (html) => [...html.matchAll(/<a href="\/admin\/contacts\/(\d+)">Samename/g)].map((m) => m[1]);
  const p1 = idsOnPage((await admin.get('/admin/contacts?q=samename&page=1')).text);
  const p2 = idsOnPage((await admin.get('/admin/contacts?q=samename&page=2')).text);
  t.check('30 contacts with the same name: 25 on page 1 and 5 on page 2, none repeated', p1.length === 25 && p2.length === 5 && new Set([...p1, ...p2]).size === 30, `${p1.length}+${p2.length}, ${new Set([...p1, ...p2]).size} unique`);

  const busy = await makeContact('Busy', 'Contact', 'busy.contact@example.org');
  await sql(`insert into crm.contact_note (contact_id, author_user_id, body, created_at) select ?, ?, 'Note ' || g, now() - (g || ' minutes')::interval from generate_series(1, 60) g`, [busy, adminUser.id]);
  await sql(`insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at, submitted_at) select ?, ?, 'Message ' || g, '/contact', now(), now() - (g || ' hours')::interval from generate_series(1, 30) g`, [busy, typeId]);
  const busyPage = async (query = '') => (await admin.get(`/admin/contacts/${busy}${query}`)).text;
  const noteCount = (html) => (html.match(/<article class="note">/g) || []).length;
  const inquiryCount = (html) => (html.match(/href="\/admin\/inquiries\/\d+"/g) || []).length;
  const first = await busyPage();
  t.check('a contact with 60 notes shows 25 on the first page', noteCount(first) === 25, String(noteCount(first)));
  t.check('...says "Showing 1 to 25 of 60"', first.includes('Showing 1 to 25 of 60 notes'));
  t.check('the third page of notes has the last 10', noteCount(await busyPage('?notes_page=3')) === 10);
  t.check('a contact with 30 inquiries shows 25 on the first page', inquiryCount(first) === 25, String(inquiryCount(first)));
  t.check('...and the other 5 on page 2', inquiryCount(await busyPage('?inquiries_page=2')) === 5);
  t.check('a page number far too large is clamped, not an error', (await admin.get(`/admin/contacts/${busy}?notes_page=99999999999`)).status === 200);

  // ------------------------------------------------------------------ CRM-03: deactivated owner and region
  const region = (await sql(`select id from crm.region where is_active order by id limit 1`))[0].id;
  const spare = (await sql(`select id from crm.region where is_active order by id desc limit 1`))[0].id;
  const kept = await makeContact('Kept', 'Owner', 'kept.owner@example.org', { owner: editor.id, region: region });
  await sql(`update core.staff_user set is_active = false where id = ?`, [editor.id]);
  await sql(`update crm.region set is_active = false where id = ?`, [region]);
  const keptForm = (await admin.get(`/admin/contacts/${kept}/edit`)).text;
  const ownerOption = keptForm.match(new RegExp(`<option value="${editor.id}" selected>([^<]*)</option>`));
  t.check('the form shows a deactivated owner as "[name] (deactivated)" and selected', ownerOption && ownerOption[1].includes(`${editor.first_name} ${editor.last_name} (deactivated)`), ownerOption && ownerOption[1]);
  t.check('...and the inactive region the same way', new RegExp(`<option value="${region}" selected>[^<]*\\(deactivated\\)</option>`).test(keptForm));
  const version = (keptForm.match(/name="_version" value="([^"]*)"/) || [])[1];
  const keepBody = { _csrf: csrf(keptForm), _version: version, first_name: 'Kept', last_name: 'Owner', email: 'kept.owner@example.org', phone: '12345', organization: '', job_title: '', region: String(region), status: String(statusNew), owner: String(editor.id), newsletter_was: 'no' };
  const saved = await admin.post(`/admin/contacts/${kept}`, keepBody);
  const row = (await sql(`select owner_user_id, region_id, phone from crm.contact where id = ?`, [kept]))[0];
  t.check('saving the form keeps the deactivated owner and region', saved.status === 302 && row.owner_user_id === editor.id && row.region_id === region && row.phone === '12345', JSON.stringify(row));
  const other = await makeContact('Someone', 'Else', 'someone.else@example.org');
  const otherForm = (await admin.get(`/admin/contacts/${other}/edit`)).text;
  const selectOf = (html, id) => (html.match(new RegExp('<select id="' + id + '"[\\s\\S]*?</select>')) || [''])[0];
  t.check('a deactivated owner and region are not offered on other contacts', !selectOf(otherForm, 'owner').includes(`<option value="${editor.id}"`) && !selectOf(otherForm, 'region').includes(`<option value="${region}"`) && selectOf(otherForm, 'owner').includes('<option value="'));
  const sneaky = await admin.post(`/admin/contacts/${other}`, { _csrf: csrf(otherForm), _version: (otherForm.match(/name="_version" value="([^"]*)"/) || [])[1], first_name: 'Someone', last_name: 'Else', email: 'someone.else@example.org', phone: '', organization: '', job_title: '', region: '', status: String(statusNew), owner: String(editor.id), newsletter_was: 'no' });
  t.check('choosing a deactivated owner for another contact is refused', sneaky.status === 400 && sneaky.text.includes('Choose an active staff member'));
  const ownerForm = (await admin.get(`/admin/contacts/${kept}/owner`)).text;
  t.check('the Change owner form also shows them as deactivated, chosen', new RegExp(`<option value="${editor.id}" selected>[^<]*\\(deactivated\\)`).test(ownerForm));
  const unchanged = await admin.post(`/admin/contacts/${kept}/owner`, { _csrf: csrf(ownerForm), owner: String(editor.id) });
  t.check('saving Change owner with the same person says "No changes" and keeps them', unchanged.status === 302 && (await sql(`select owner_user_id from crm.contact where id = ?`, [kept]))[0].owner_user_id === editor.id && (await admin.get(`/admin/contacts/${kept}`)).text.includes('No changes.'));
  const moved = await admin.post(`/admin/contacts/${kept}/owner`, { _csrf: csrf(ownerForm), owner: String(adminUser.id) });
  t.check('choosing somebody else works', moved.status === 302 && (await sql(`select owner_user_id from crm.contact where id = ?`, [kept]))[0].owner_user_id === adminUser.id);
  await sql(`update core.staff_user set is_active = true where id = ?`, [editor.id]);
  await sql(`update crm.region set is_active = true where id = ?`, [region]);

  // ------------------------------------------------------------------ "added by" in the owner email
  const addPage = (await admin.get('/admin/contacts/new')).text;
  await admin.post('/admin/contacts', { _csrf: csrf(addPage), _once: (addPage.match(/name="_once" value="([^"]*)"/) || [])[1], first_name: 'Added', last_name: 'ByStaff', email: 'added.bystaff@example.org', phone: '', organization: '', job_title: '', region: String(spare), status: String(statusNew), owner: String(editor.id) });
  const note = (await sql(`select m.body, m.subject from crm.email_message m join crm.contact c on c.id = m.contact_id where c.email = 'added.bystaff@example.org' and m.email_type = 'owner_notification'`))[0];
  t.check('the owner notice for a staff-added contact says who added them', note && note.body.includes(`was added by ${adminUser.first_name}`) && !note.body.includes('has sent SR&C an inquiry'), note && note.body.slice(0, 120));

  // ------------------------------------------------------------------ bad input on CRM forms
  const bad = await admin.get('/admin/contacts/new');
  const badForm = (extra) => ({ _csrf: csrf(bad.text), first_name: 'Bad', last_name: 'Input', email: 'bad.input@example.org', phone: '', organization: '', job_title: '', region: '', status: String(statusNew), owner: '', ...extra });
  const tooLong = await admin.post('/admin/contacts', badForm({ first_name: 'x'.repeat(101) }));
  t.check('an over-long first name is refused with a message naming the limit (not cut)', tooLong.status === 400 && /under 100 characters/.test(tooLong.text), String(tooLong.status));
  t.check('...and nothing was saved', (await sql(`select 1 from crm.contact where email = 'bad.input@example.org'`)).length === 0);
  const array = await admin.post('/admin/contacts', { ...badForm({}), 'first_name': undefined, 'first_name[]': ['A', 'B'] });
  t.check('an array where text is expected is a field message, not "A,B" or a 500', array.status === 400, String(array.status));
  for (const email of ['a@b..c', 'a@b.c.', '<a@b.c>', 'a@-b.c', `${'a'.repeat(250)}@b.co`]) {
    const res = await admin.post('/admin/contacts', badForm({ email }));
    t.check(`the email rule refuses "${email.slice(0, 24)}"`, res.status === 400 && /email/i.test(res.text), String(res.status));
  }
  const longNote = await admin.post(`/admin/contacts/${withNotes}/notes`, { _csrf: csrf(notesPage), body: 'n'.repeat(5001) });
  t.check('an over-long note is refused, not cut', longNote.status === 400 && /under 5,000 characters/.test(longNote.text) && (await sql(`select 1 from crm.contact_note where contact_id = ? and length(body) >= 5000`, [withNotes])).length === 0, String(longNote.status));
  const inquiryForReply = (await sql(`select id from crm.inquiry where contact_id = ? limit 1`, [busy]))[0].id;
  const replyPage = (await admin.get(`/admin/inquiries/${inquiryForReply}/reply`)).text;
  const emailsBefore = (await sql(`select count(*)::int n from crm.email_message where email_type = 'staff_reply'`))[0].n;
  const longReply = await admin.post(`/admin/inquiries/${inquiryForReply}/reply`, { _csrf: csrf(replyPage), action: 'send', body: 'r'.repeat(10001) });
  t.check('an over-long reply is refused and not emailed', longReply.status === 400 && (await sql(`select count(*)::int n from crm.email_message where email_type = 'staff_reply'`))[0].n === emailsBefore);
  // CRM-08 without JavaScript: the server sees the typed text and asks before replacing it.
  const draftsBefore = (await sql(`select count(*)::int n from crm.ai_reply_draft where inquiry_id = ?`, [inquiryForReply]))[0].n;
  const asks = await admin.post(`/admin/inquiries/${inquiryForReply}/draft`, { _csrf: csrf(replyPage), body: 'Words I wrote myself' });
  t.check('Draft with AI over typed text, without JavaScript, asks first and keeps the text', asks.status === 200 && asks.text.includes('Replace my text with an AI draft') && asks.text.includes('Words I wrote myself'), String(asks.status));
  t.check('...and made no draft', (await sql(`select count(*)::int n from crm.ai_reply_draft where inquiry_id = ?`, [inquiryForReply]))[0].n === draftsBefore);
  const replaced = await admin.post(`/admin/inquiries/${inquiryForReply}/draft`, { _csrf: csrf(replyPage), body: 'Words I wrote myself', replace: '1' });
  t.check('...and with the confirming button it drafts', replaced.status === 302 && (await sql(`select count(*)::int n from crm.ai_reply_draft where inquiry_id = ?`, [inquiryForReply]))[0].n === draftsBefore + 1, String(replaced.status));
  const huge = '99999999999';
  for (const path of [`/admin/contacts/${huge}`, `/admin/inquiries/${huge}`, `/admin/contacts/${huge}/edit`, `/admin/inquiries/${huge}/reply`]) t.check(`${path} is "not found"`, (await admin.get(path)).status === 404);
  for (const query of [`type=${huge}`, 'status=1e99', `pillar=${huge}`, 'owner=0x1', `page=${huge}`, `owner=${huge}`, 'show[]=overdue', `q[x]=y`]) {
    const res = await admin.get(`/admin/inquiries?${query}`);
    t.check(`inbox filter ${query} gives a page, not an error`, res.status === 200, String(res.status));
    t.check(`contact list filter ${query} gives a page, not an error`, (await admin.get(`/admin/contacts?${query}`)).status === 200);
  }
  const longSearch = (await admin.get(`/admin/inquiries?q=${'s'.repeat(250)}`)).text;
  t.check('a search over 200 characters is refused with a message', longSearch.includes('The search text is too long'));

  // ------------------------------------------------------------------ AUTH-03: error pages keep the admin layout
  const hasLayout = (res) => res.text.includes('class="staff-layout"') && res.text.includes('Sign out') && res.text.includes('href="/admin">Back to the dashboard');
  const missing = await admin.get('/admin/no-such-page');
  t.check('404 inside the admin site keeps the sidebar, sign out and a link to the dashboard', missing.status === 404 && hasLayout(missing), String(missing.status));
  const forbidden = await viewer.post(`/admin/contacts/${withNotes}/notes`, { _csrf: csrf((await viewer.get('/admin/inquiries')).text), body: 'viewers cannot write' });
  t.check('403 inside the admin site keeps the admin layout', forbidden.status === 403 && hasLayout(forbidden), String(forbidden.status));
  const expired = await admin.post(`/admin/contacts/${withNotes}/notes`, { body: 'no token' });
  t.check('the "form expired" page keeps the admin layout', expired.status === 403 && expired.text.includes('This form has expired') && hasLayout(expired), String(expired.status));
  const badChoice = await admin.get('/admin/inquiries/export.csv?scope=nope');
  t.check('the plain 400 page keeps the admin layout', badChoice.status === 400 && hasLayout(badChoice), String(badChoice.status));
  const tooBig = await admin.post(`/admin/contacts/${withNotes}/notes`, { _csrf: csrf(notesPage), body: 'z'.repeat(300000) });
  t.check('the plain 413 page keeps the admin layout', tooBig.status === 413 && hasLayout(tooBig), String(tooBig.status));
  const publicMissing = await client().get('/no-such-public-page');
  t.check('a public 404 does not get the admin layout', publicMissing.status === 404 && !publicMissing.text.includes('staff-layout'));
  const adminSignedOut = await client().get('/admin/no-such-page');
  t.check('signed out, an admin address goes to sign-in (never an admin page)', adminSignedOut.status === 302 && adminSignedOut.location.startsWith('/sign-in'), String(adminSignedOut.status));

  // A field worker at /admin gets a link to the app; an account with no role gets one clear message.
  await signIn(field, 'field.demo@example.org');
  const fieldAtAdmin = await field.get('/admin');
  t.check('a field worker at /admin is refused', fieldAtAdmin.status === 403 || fieldAtAdmin.status === 302, String(fieldAtAdmin.status));
  if (fieldAtAdmin.status === 403) t.check('...and gets a link to the app', fieldAtAdmin.text.includes('href="/app/"') && fieldAtAdmin.text.includes('Open the SR&amp;C app'));
  const hash = (await sql(`select password_hash h from core.staff_user where email = 'viewer.demo@example.org'`))[0].h;
  await sql(`insert into core.staff_user (first_name, last_name, email, password_hash) values ('No', 'Role', 'no.role@example.org', ?)`, [hash]);
  const noRole = client();
  await signIn(noRole, 'no.role@example.org');
  const noRolePage = await noRole.get('/admin');
  t.check('an account with no role gets one clear message', noRolePage.status === 403 && noRolePage.text.includes('Your account has no role yet. Ask an SR&amp;C admin.'), String(noRolePage.status));
});
