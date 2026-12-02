// LOAD-08: the sidebar badge counts are remembered for 30 seconds and
//          forgotten as soon as anything is changed through the app.
// LOAD-13: an inquiry whose follow-up (triage, auto-reply, owner) was cut off
//          by a restart is picked up again, once, and shutdown waits for
//          follow-ups that are still running.

const t = require('./lib')(__filename);
const navCounts = require('../../src/services/nav-counts');
const inquiries = require('../../src/services/inquiries');

t.run(async ({ client, signIn, sql }) => {
  // ---------- LOAD-08: the helper
  let asked = 0;
  const count = async () => { asked += 1; return 7; };
  navCounts.clear();
  const first = await navCounts.cached('test', count);
  const second = await navCounts.cached('test', count);
  t.check('a count is asked for once and then remembered', first === 7 && second === 7 && asked === 1, `asked ${asked} times`);
  navCounts.clear();
  await navCounts.cached('test', count);
  t.check('after clear() it is counted again', asked === 2, `asked ${asked} times`);
  t.check('counts are kept for 30 seconds', navCounts.KEEP_MS === 30000);

  // ---------- LOAD-08: through the app
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const badge = async () => {
    const page = await admin.get('/admin/users');
    const match = /href="\/admin\/entries"[^>]*>[\s\S]*?<\/a>/.exec(page.text);
    const number = match && /class="badge">(\d[\d,]*)/.exec(match[0]);
    return number ? Number(number[1].replace(/,/g, '')) : 0;
  };
  const start = await badge();
  // Changed behind the app's back (straight in the database): the badge keeps its remembered number.
  const pending = (await sql(`select id from review_status where code = 'pending'`))[0].id;
  const other = (await sql(`select e.id, e.review_status_id from field_entry e join review_status rs on rs.id = e.review_status_id where rs.code = 'approved' order by e.id limit 1`))[0];
  await sql('update field_entry set review_status_id = ? where id = ?', [pending, other.id]);
  const remembered = await badge();
  t.check('the badge is remembered between page loads', remembered === start, `${start} then ${remembered}`);
  // Any change made through the app (here: a sign-in by someone else) clears the memory.
  await signIn(client(), 'editor.demo@example.org');
  const fresh = await badge();
  t.check('after any change through the app, the badge is counted again', fresh === start + 1, `${start} then ${fresh}`);
  await sql('update field_entry set review_status_id = ? where id = ?', [other.review_status_id, other.id]);
  navCounts.clear();

  // ---------- LOAD-13: shutdown waits for a running follow-up
  const pick = async (table) => String((await sql(`select id from ${table} order by id limit 1`))[0].id);
  const sent = await client().post('/get-involved', {
    inquiry_type: 'donor', name: 'Follow Up Waiter', email: 'follow.up.waiter@example.org', organization: 'Waiter Fund',
    region: await pick('region'), pillars: await pick('pillar'), support: await pick('support_type'), giving_range: await pick('giving_range'),
    message: 'We would like to fund water tank projects next year.', consent: 'yes', source_page: '/get-involved',
  });
  t.check('a public inquiry is accepted', [302, 303].includes(sent.status), `${sent.status} ${sent.text.slice(0, 160).replace(/\s+/g, ' ')}`);
  await inquiries.settle(20000);
  const waited = (await sql(`select i.id, (select count(*) from crm.ai_triage a where a.inquiry_id = i.id)::int triage,
                                    (select count(*) from crm.email_message m where m.inquiry_id = i.id and m.email_type = 'auto_reply')::int replies
                             from crm.inquiry i join crm.contact c on c.id = i.contact_id where lower(c.email) = 'follow.up.waiter@example.org'`))[0];
  t.check('settle() returns only once the follow-up has finished', Boolean(waited) && waited.triage === 1 && waited.replies === 1, JSON.stringify(waited));

  // ---------- LOAD-13: a follow-up that never ran is picked up
  // An inquiry saved ten minutes ago with nothing after it: what a restart in the wrong moment leaves behind.
  const contact = (await sql(`insert into crm.contact (first_name, last_name, email, contact_status_id)
                              values ('Missed', 'Followup', 'missed.followup@example.org', (select id from crm.contact_status where code = 'new')) returning id`))[0];
  const missed = (await sql(`insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at, submitted_at)
                             values (?, (select id from crm.inquiry_type where code = 'donor'), 'We would like to fund a clinic solar system.', '/get-involved', now(), now() - interval '10 minutes') returning id`, [contact.id]))[0];
  // Too new (its own follow-up may still be running) and too old (more than a day) are both left alone.
  const young = (await sql(`insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at, submitted_at)
                            values (?, (select id from crm.inquiry_type where code = 'donor'), 'A second message, just now.', '/get-involved', now(), now()) returning id`, [contact.id]))[0];
  const old = (await sql(`insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at, submitted_at)
                          values (?, (select id from crm.inquiry_type where code = 'donor'), 'A message from last week.', '/get-involved', now(), now() - interval '3 days') returning id`, [contact.id]))[0];
  const state = async (id) => (await sql(`select (select count(*) from crm.ai_triage a where a.inquiry_id = ?)::int triage,
                                                 (select count(*) from crm.email_message m where m.inquiry_id = ? and m.email_type = 'auto_reply')::int replies`, [id, id]))[0];

  // Two copies of the app looking at the same moment: each inquiry is still handled once.
  await Promise.all([inquiries.recoverMissed(), inquiries.recoverMissed()]);
  const after = await state(missed.id);
  t.check('the missed inquiry is triaged and gets its auto-reply', after.triage === 1 && after.replies === 1, JSON.stringify(after));
  t.check('...exactly once, even with two copies of the app looking', after.replies === 1 && after.triage === 1);
  const youngState = await state(young.id);
  const oldState = await state(old.id);
  t.check('an inquiry from the last two minutes is left to its own follow-up', youngState.triage === 0 && youngState.replies === 0, JSON.stringify(youngState));
  t.check('an inquiry older than a day is left alone', oldState.triage === 0 && oldState.replies === 0, JSON.stringify(oldState));
  const again = await inquiries.recoverMissed();
  const later = await state(missed.id);
  t.check('looking again does nothing more', later.replies === 1 && later.triage === 1, `${again} recovered; ${JSON.stringify(later)}`);

  // A triaged, not-spam inquiry with no auto-reply gets the reply without asking the AI again.
  await sql(`delete from crm.email_message where inquiry_id = ? and email_type = 'auto_reply'`, [missed.id]);
  await inquiries.recoverMissed();
  const replied = await state(missed.id);
  t.check('a triaged inquiry with no auto-reply gets one, and keeps its one triage', replied.replies === 1 && replied.triage === 1, JSON.stringify(replied));
});
