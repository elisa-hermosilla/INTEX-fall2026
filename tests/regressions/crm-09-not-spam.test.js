// CRM-09: "This is not spam" runs the follow-up that was skipped while the
// inquiry was flagged: the auto-reply to the sender. It runs once, however
// often the flag is cleared. Since v0.6 it assigns no owner (new inquiries
// start Unassigned), even when the inquiry type has a usual owner.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  const visitor = client();
  await signIn(admin, 'admin.demo@example.org');
  const editorId = (await sql(`select id from core.staff_user where email = 'editor.demo@example.org'`))[0].id;
  // A usual owner for the type: before v0.6 this person was assigned automatically.
  await sql(`update crm.inquiry_type set default_owner_user_id = ? where code = 'question'`, [editorId]);

  // The public Contact form creates an "Ask a question" inquiry. The mock AI flags this wording as spam.
  const sentForm = await visitor.post('/contact', { name: 'Not Spam', email: 'not.spam@example.org', message: 'Buy now: guaranteed ranking SEO backlinks for your website', consent: 'yes' });
  t.check('the public form accepts the message', sentForm.status === 303 || sentForm.status === 302, String(sentForm.status));
  let inquiry = null;
  for (let i = 0; i < 60 && !(inquiry && inquiry.triaged); i += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 250); });
    inquiry = (await sql(`select i.id, i.contact_id, i.is_spam, exists (select 1 from crm.ai_triage a where a.inquiry_id = i.id) triaged from crm.inquiry i join crm.contact c on c.id = i.contact_id where c.email = 'not.spam@example.org'`))[0];
  }
  t.check('the AI flagged it as spam, and no follow-up ran', inquiry && inquiry.is_spam, JSON.stringify(inquiry));
  const emails = (type) => sql(`select to_email from crm.email_message where inquiry_id = ? and email_type = ?`, [inquiry.id, type]);
  const ownerOf = async () => (await sql(`select owner_user_id from crm.contact where id = ?`, [inquiry.contact_id]))[0].owner_user_id;
  t.check('...no auto-reply was sent', (await emails('auto_reply')).length === 0);
  t.check('...no owner was assigned', (await ownerOf()) === null);
  t.check('...no owner email was sent', (await emails('owner_notification')).length === 0);

  // Staff clear the flag.
  const page = `/admin/inquiries/${inquiry.id}`;
  const cleared = await admin.submit(`${page}/spam`, { spam: '0' }, page);
  t.check('"This is not spam" is accepted', cleared.status === 302, String(cleared.status));
  t.check('the inquiry is no longer spam', (await sql(`select is_spam from crm.inquiry where id = ?`, [inquiry.id]))[0].is_spam === false);
  const replies = await emails('auto_reply');
  t.check('the auto-reply was sent to the sender', replies.length === 1 && replies[0].to_email === 'not.spam@example.org', JSON.stringify(replies));
  t.check('no owner was assigned: the inquiry waits in Unassigned (v0.6)', (await ownerOf()) === null, String(await ownerOf()));
  const mails = await emails('owner_notification');
  t.check('...so no owner email was sent', mails.length === 0, JSON.stringify(mails));
  t.check('the contact page notes show the auto-reply and the notice', (await sql(`select count(*)::int n from crm.contact_note where contact_id = ? and body in ('Auto-reply sent to submitter.')`, [inquiry.contact_id]))[0].n === 1);
  t.check('the page says what ran', (await admin.get(page)).text.includes('The follow-up that was skipped has now run'));

  // Marking it as spam and clearing it again, or clearing it twice at once, sends nothing more.
  await admin.submit(`${page}/spam`, { spam: '1' }, page);
  await Promise.all([1, 2].map(async () => admin.post(`${page}/spam`, { spam: '0', _csrf: await admin.token(page) })));
  t.check('clearing the flag again sends no second auto-reply', (await emails('auto_reply')).length === 1, String((await emails('auto_reply')).length));
  t.check('...and still no owner email', (await emails('owner_notification')).length === 0, String((await emails('owner_notification')).length));
  t.check('...and the inquiry is not spam', (await sql(`select is_spam from crm.inquiry where id = ?`, [inquiry.id]))[0].is_spam === false);
});
