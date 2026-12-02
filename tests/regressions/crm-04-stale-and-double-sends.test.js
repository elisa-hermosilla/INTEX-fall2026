// CRM-04 and LOAD-12 (Area D): two people editing the same contact, and the
// same form sent several times at the same moment.
//
//   - A save over somebody else's newer save is NOT written; the person sees
//     the saved values beside their own.
//   - A form opened earlier never changes the newsletter opt-in unless the
//     person changed that box (a contact who unsubscribed was re-subscribed).
//   - Three identical "Send reply" posts at the same moment send one email;
//     the same for Change owner, Change status and Add note.
//   - Two "Add contact" posts with the same new email at the same moment: one
//     succeeds and the other gets the usual message, never a 500.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const a = client();
  const b = client();
  await signIn(a, 'admin.demo@example.org');
  await signIn(b, 'editor.demo@example.org');

  const field = (html, name) => {
    const m = html.match(new RegExp(`name="${name}" value="([^"]*)"`));
    return m ? m[1].replace(/&amp;/g, '&') : null;
  };
  const csrf = (html) => field(html, '_csrf');
  const once = (html) => field(html, '_once');

  // ------------------------------------------------------------------ stale contact form
  const [{ id: contactId }] = await sql(
    `insert into crm.contact (first_name, last_name, email, contact_status_id, newsletter_opt_in_at, phone)
     values ('Stale', 'Tester', 'stale.tester@example.org', (select id from crm.contact_status where code = 'new'), now(), '111') returning id`
  );
  const regionId = (await sql(`select id from crm.region where is_active order by id limit 1`))[0].id;
  const statusNew = (await sql(`select id from crm.contact_status where code = 'new'`))[0].id;
  const base = { first_name: 'Stale', last_name: 'Tester', email: 'stale.tester@example.org', organization: '', job_title: '', region: '', status: String(statusNew), owner: '' };

  const formA = (await a.get(`/admin/contacts/${contactId}/edit`)).text;
  const formB = (await b.get(`/admin/contacts/${contactId}/edit`)).text;
  const versionA = field(formA, '_version');
  t.check('the edit form carries the record version', Boolean(versionA), String(versionA));
  t.check('the edit form carries what the newsletter box showed', field(formA, 'newsletter_was') === 'yes');

  // B changes the phone and removes the newsletter opt-in, and saves first.
  const savedB = await b.post(`/admin/contacts/${contactId}`, { ...base, phone: '222', newsletter_was: 'yes', _version: field(formB, '_version'), _csrf: csrf(formB) });
  t.check('the first person saves', savedB.status === 302, String(savedB.status));
  t.check("...and their change is stored (phone 222, opt-in removed)", (await sql(`select phone, newsletter_opt_in_at from crm.contact where id = ?`, [contactId]))[0].phone === '222');
  // The second save must not undo that opt-in removal. (The box is sent unchecked when a person unchecks it, so B did change it.)
  const afterB = (await sql(`select newsletter_opt_in_at from crm.contact where id = ?`, [contactId]))[0];
  t.check("B's change of the newsletter box was applied", afterB.newsletter_opt_in_at === null);

  // A saves a different change from the OLD form (box still checked, untouched).
  const staleA = await a.post(`/admin/contacts/${contactId}`, { ...base, phone: '111', job_title: 'Treasurer', newsletter: 'yes', newsletter_was: 'yes', _version: versionA, _csrf: csrf(formA) });
  t.check('a stale save is refused with 409', staleA.status === 409, String(staleA.status));
  t.check('the page says someone else changed it', staleA.text.includes('Someone else changed this while you were editing'));
  t.check("the page shows their value (222) beside the person's own (111)", staleA.text.includes('<td>222</td>') && staleA.text.includes('<td>111</td>'));
  const row = (await sql(`select phone, job_title, newsletter_opt_in_at from crm.contact where id = ?`, [contactId]))[0];
  t.check('nothing was written by the stale save', row.phone === '222' && row.job_title === null, JSON.stringify(row));
  t.check('the stale save did not re-subscribe the contact', row.newsletter_opt_in_at === null);

  // The re-rendered form works: new version, and the untouched box now follows the saved record.
  const newVersion = field(staleA.text, '_version');
  t.check('the returned form carries the new version', Boolean(newVersion) && newVersion !== versionA);
  t.check('the returned form shows the newsletter box as saved (unchecked)', field(staleA.text, 'newsletter_was') === 'no' && !/name="newsletter" value="yes" checked/.test(staleA.text));
  const again = await a.post(`/admin/contacts/${contactId}`, { ...base, phone: '222', job_title: 'Treasurer', newsletter_was: 'no', _version: newVersion, _csrf: csrf(staleA.text) });
  t.check('saving again after looking works', again.status === 302, String(again.status));
  const row2 = (await sql(`select job_title, newsletter_opt_in_at from crm.contact where id = ?`, [contactId]))[0];
  t.check('...and the opt-in is still off', row2.job_title === 'Treasurer' && row2.newsletter_opt_in_at === null);

  // An old cached page with no version, still carrying the old box state, cannot re-subscribe either.
  const old = await a.post(`/admin/contacts/${contactId}`, { ...base, phone: '222', job_title: 'Treasurer', newsletter: 'yes', newsletter_was: 'yes', _csrf: csrf(staleA.text) });
  t.check('an untouched newsletter box never changes the opt-in, even with no version', (await sql(`select newsletter_opt_in_at from crm.contact where id = ?`, [contactId]))[0].newsletter_opt_in_at === null, String(old.status));
  // But a person who really ticks the box does opt the contact in.
  const ticked = await a.post(`/admin/contacts/${contactId}`, { ...base, phone: '222', job_title: 'Treasurer', newsletter: 'yes', newsletter_was: 'no', _csrf: csrf(staleA.text) });
  t.check('ticking the box opts the contact in', (await sql(`select newsletter_opt_in_at from crm.contact where id = ?`, [contactId]))[0].newsletter_opt_in_at !== null, String(ticked.status));
  // Nothing changed: "No changes".
  const same = await a.post(`/admin/contacts/${contactId}`, { ...base, phone: '222', job_title: 'Treasurer', newsletter: 'yes', newsletter_was: 'yes', _csrf: csrf(staleA.text) });
  t.check('saving with no changes redirects', same.status === 302);
  t.check('...and says "No changes"', (await a.get(`/admin/contacts/${contactId}`)).text.includes('No changes.'));

  // ------------------------------------------------------------------ Send reply, three at once
  const [{ id: inquiryId }] = await sql(
    `insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at) values (?, (select id from crm.inquiry_type order by id limit 1), 'Please reply', '/contact', now()) returning id`,
    [contactId]
  );
  const replyPage = (await a.get(`/admin/inquiries/${inquiryId}/reply`)).text;
  const replyForm = { _csrf: csrf(replyPage), _once: once(replyPage), action: 'send', body: 'Thank you for writing. This is one reply.' };
  const sentBefore = (await sql(`select count(*)::int n from crm.email_message where email_type = 'staff_reply' and inquiry_id = ?`, [inquiryId]))[0].n;
  const replies = await Promise.all([1, 2, 3].map(() => a.post(`/admin/inquiries/${inquiryId}/reply`, replyForm)));
  t.check('three identical Send reply posts all answer with a redirect (no 500)', replies.every((r) => r.status === 302), replies.map((r) => r.status).join(','));
  const sentAfter = (await sql(`select count(*)::int n from crm.email_message where email_type = 'staff_reply' and inquiry_id = ?`, [inquiryId]))[0].n;
  t.check('...and exactly one email was sent', sentAfter - sentBefore === 1, `${sentAfter - sentBefore}`);
  t.check('...and the reply was noted once', (await sql(`select count(*)::int n from crm.contact_note where contact_id = ? and body like 'Sent a reply by email%'`, [contactId]))[0].n === 1);

  // A post that names no button sends nothing (CRM-11), and an empty box is refused before anything.
  const fresh = (await a.get(`/admin/inquiries/${inquiryId}/reply`)).text;
  const noButton = await a.post(`/admin/inquiries/${inquiryId}/reply`, { _csrf: csrf(fresh), _once: once(fresh), body: 'No button was pressed' });
  t.check('a reply posted without the Send button sends nothing', noButton.status === 400 && (await sql(`select count(*)::int n from crm.email_message where email_type = 'staff_reply' and inquiry_id = ?`, [inquiryId]))[0].n === 1, String(noButton.status));
  const empty = await a.post(`/admin/inquiries/${inquiryId}/reply`, { _csrf: csrf(fresh), _once: once(fresh), action: 'send', body: '   ' });
  t.check('an empty reply is refused with the empty message', empty.status === 400 && empty.text.includes('Write the reply before saving or sending it.'));

  // ------------------------------------------------------------------ Change owner, status, note: three at once
  const editorId = (await sql(`select id from core.staff_user where email = 'editor.demo@example.org'`))[0].id;
  const ownerPage = (await a.get(`/admin/contacts/${contactId}/owner`)).text;
  const ownerForm = { _csrf: csrf(ownerPage), _once: once(ownerPage), owner: String(editorId) };
  const ownerMailsBefore = (await sql(`select count(*)::int n from crm.email_message where email_type = 'owner_notification' and contact_id = ?`, [contactId]))[0].n;
  const owners = await Promise.all([1, 2, 3].map(() => a.post(`/admin/contacts/${contactId}/owner`, ownerForm)));
  t.check('three identical Change owner posts: no 500', owners.every((r) => r.status === 302), owners.map((r) => r.status).join(','));
  const ownerMailsAfter = (await sql(`select count(*)::int n from crm.email_message where email_type = 'owner_notification' and contact_id = ?`, [contactId]))[0].n;
  t.check('...and the new owner was emailed once', ownerMailsAfter - ownerMailsBefore === 1, `${ownerMailsAfter - ownerMailsBefore}`);

  const statusPage = (await a.get(`/admin/contacts/${contactId}/status`)).text;
  const statusForm = { _csrf: csrf(statusPage), _once: once(statusPage), status: 'in_conversation' };
  const statuses = await Promise.all([1, 2, 3].map(() => a.post(`/admin/contacts/${contactId}/status`, statusForm)));
  t.check('three identical Change status posts: no 500', statuses.every((r) => r.status === 302), statuses.map((r) => r.status).join(','));
  t.check('...and the status history has one entry for it', (await sql(`select count(*)::int n from crm.contact_status_history h join crm.contact_status s on s.id = h.to_status_id where h.contact_id = ? and s.code = 'in_conversation'`, [contactId]))[0].n === 1);
  const unchanged = await a.post(`/admin/contacts/${contactId}/status`, { _csrf: csrf(statusPage), status: 'in_conversation' });
  t.check('Change status to the same status says "No changes"', unchanged.status === 302 && (await a.get(`/admin/contacts/${contactId}`)).text.includes('No changes.'));

  const notePage = (await a.get(`/admin/contacts/${contactId}/notes/new`)).text;
  const noteForm = { _csrf: csrf(notePage), _once: once(notePage), body: 'One note, sent three times at once' };
  const notes = await Promise.all([1, 2, 3].map(() => a.post(`/admin/contacts/${contactId}/notes`, noteForm)));
  t.check('three identical Add note posts: no 500', notes.every((r) => r.status === 302), notes.map((r) => r.status).join(','));
  t.check('...and one note was added', (await sql(`select count(*)::int n from crm.contact_note where contact_id = ? and body = 'One note, sent three times at once'`, [contactId]))[0].n === 1);

  // ------------------------------------------------------------------ Add contact
  const addPage = (await a.get('/admin/contacts/new')).text;
  const newContact = (email, token) => ({ _csrf: csrf(addPage), _once: token, first_name: 'Double', last_name: 'Add', email, status: String(statusNew), owner: '', region: '', organization: 'Race Org', phone: '', job_title: '' });
  // The same form three times: one contact.
  const sameToken = once(addPage);
  const three = await Promise.all([1, 2, 3].map(() => a.post('/admin/contacts', newContact('race.one@example.org', sameToken))));
  t.check('three identical Add contact posts: no 500', three.every((r) => r.status === 302), three.map((r) => r.status).join(','));
  t.check('...and one contact was added', (await sql(`select count(*)::int n from crm.contact where lower(email) = 'race.one@example.org'`))[0].n === 1);
  // Two different forms, the same new address, at the same moment.
  const pageB = (await a.get('/admin/contacts/new')).text;
  const two = await Promise.all([a.post('/admin/contacts', newContact('race.two@example.org', once(addPage) + 'x')), a.post('/admin/contacts', { ...newContact('race.two@example.org', once(pageB)), _csrf: csrf(pageB) })]);
  const codes = two.map((r) => r.status).sort();
  t.check('same new email at the same moment: one succeeds and the other is refused with a message (no 500)', codes[0] === 302 && codes[1] === 400, codes.join(','));
  const refused = two.find((r) => r.status === 400);
  t.check('...with the usual duplicate-email message', refused && refused.text.includes('Another contact already has this email address.'));
  t.check('...and only one contact has that address', (await sql(`select count(*)::int n from crm.contact where lower(email) = 'race.two@example.org'`))[0].n === 1);
  // Same new organization at the same moment: one organization row.
  t.check('both contacts share one "Race Org" organization row', (await sql(`select count(*)::int n from crm.organization where lower(name) = 'race org'`))[0].n === 1);
});
