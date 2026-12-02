// ENT-09 and LOAD-14: sending the Donor Newsletter.
//
// Before v0.4 the list of recipients was read once, the newsletter was marked
// "Sent" before the first email, and the emails went out one by one inside a
// single web request. Someone who unsubscribed while it ran still got it; if
// the request died part-way the newsletter said "Sent", could not be sent
// again, and nothing recorded who was missed.
//
// Now: one "queued" email row per subscriber is written first; the opt-in is
// checked again just before each email; the status is "Sending" until every
// row is sent or failed; and an interrupted send can be continued without
// anyone getting a second copy.

const t = require('./lib')(__filename);

t.run(async (tools) => {
  const { sql, base } = tools;
  const h = require('./entries-helpers')(tools);
  const updates = require('../../src/services/donor-updates');
  const admin = await h.staff('admin.demo@example.org');
  const adminId = (await sql(`select id from core.staff_user where email = 'admin.demo@example.org'`))[0].id;

  // Enough subscribers to interrupt in the middle.
  const type = (await sql('select contact_status_id from crm.contact limit 1'))[0];
  for (let i = 1; i <= 8; i += 1) {
    await sql(`insert into crm.contact (first_name, last_name, email, contact_status_id, newsletter_opt_in_at) values (?, 'Subscriber', ?, ?, now())`, [`Send${i}`, `send${i}.test@example.org`, type.contact_status_id]);
  }
  const subscribers = await sql('select id, email from crm.contact where newsletter_opt_in_at is not null and archived_at is null and erased_at is null order by id');
  t.check('there are subscribers to send to', subscribers.length >= 10, `${subscribers.length}`);

  async function approvedNewsletter(title) {
    const made = await admin.submit('/admin/updates', { title, start: '2026-01-01', end: '2026-06-30' }, '/admin/updates/new');
    const page = made.location;
    const id = Number(String(page).split('/').pop());
    await admin.submit(page, { title, body: 'Dear friends, thank you for standing with these families.' }, page);
    await admin.submit(`${page}/approve`, {}, page);
    return { id, page };
  }
  const status = async (id) => (await sql('select status from cms.donor_update where id = ?', [id]))[0].status;
  const emails = (id) => sql('select contact_id, to_email, status from crm.email_message where donor_update_id = ? order by id', [id]);
  const waitFor = async (id, wanted) => {
    let now = await status(id);
    for (let i = 0; i < 80 && now !== wanted; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 250); });
      now = await status(id);
    }
    return now;
  };

  // ------------------------------------------------------------ 1. an interrupted send
  const first = await approvedNewsletter('Interrupted send');
  t.check('the newsletter is approved', (await status(first.id)) === 'approved');
  // Start the send, then stop after 3 emails: what a server restart in the middle leaves behind.
  const started = await updates.startSend(first.id, adminId);
  t.check('starting the send queues one email per subscriber', started.started && started.queued === subscribers.length && (await emails(first.id)).every((m) => m.status === 'queued'), JSON.stringify(started));
  await updates.runSend(first.id, { limit: 3 });
  let rows = await emails(first.id);
  t.check('after the interruption 3 are sent and the rest are still queued', rows.filter((m) => m.status === 'sent').length === 3 && rows.filter((m) => m.status === 'queued').length === subscribers.length - 3);
  t.check('the newsletter says "Sending", not "Sent"', (await status(first.id)) === 'sending');

  // The heartbeat is fresh, so right now it looks like a send in progress: nothing to continue yet.
  let shown = (await admin.get(first.page)).text;
  t.check('the page shows sent, failed and remaining', /<dt>Sent<\/dt><dd>3<\/dd>/.test(shown) && /<dt>Failed<\/dt><dd>0<\/dd>/.test(shown) && new RegExp(`<dt>Remaining</dt><dd>${subscribers.length - 3}</dd>`).test(shown));
  await h.submitForm(admin, first.page, `${first.page}/continue`, {});
  t.check('Continue does nothing while the send still looks alive', (await emails(first.id)).filter((m) => m.status === 'sent').length === 3);

  // Time passes with no heartbeat: the send is known to have stopped.
  await sql(`update cms.donor_update set send_heartbeat_at = now() - interval '10 minutes' where id = ?`, [first.id]);
  shown = (await admin.get(first.page)).text;
  t.check('the page then says sending stopped and offers "Continue sending"', shown.includes('Sending stopped before it finished') && shown.includes(`${first.page}/continue`) && shown.includes('Continue Sending'));

  // Meanwhile one person who has not been emailed yet unsubscribes, and another is archived.
  const waiting = rows.filter((m) => m.status === 'queued');
  const leaver = waiting[0];
  const archived = waiting[1];
  const link = updates.unsubscribeUrl(leaver.contact_id).replace(/^https?:\/\/[^/]+/, '');
  const unsub = await fetch(`${base}${link}`, { method: 'POST' });
  await sql('update crm.contact set archived_at = now() where id = ?', [archived.contact_id]);
  t.check('a subscriber uses the unsubscribe link while the send is interrupted', unsub.status === 200 && (await sql('select newsletter_opt_in_at from crm.contact where id = ?', [leaver.contact_id]))[0].newsletter_opt_in_at === null, String(unsub.status));

  // Continue sending.
  const resumed = await h.submitForm(admin, first.page, `${first.page}/continue`, {});
  t.check('Continue sending is accepted', resumed.status >= 300 && resumed.status < 400, String(resumed.status));
  t.check('the newsletter finishes as "Sent"', (await waitFor(first.id, 'sent')) === 'sent');
  rows = await emails(first.id);
  const perContact = new Map();
  rows.forEach((m) => perContact.set(m.contact_id, (perContact.get(m.contact_id) || 0) + 1));
  const expected = subscribers.length - 2;
  t.check('everyone still subscribed got exactly one email', rows.filter((m) => m.status === 'sent').length === expected && [...perContact.values()].every((n) => n === 1), `${rows.filter((m) => m.status === 'sent').length} sent, expected ${expected}`);
  t.check('the person who unsubscribed mid-send got nothing', !rows.some((m) => m.contact_id === leaver.contact_id));
  t.check('the contact archived mid-send got nothing', !rows.some((m) => m.contact_id === archived.contact_id));
  t.check('nothing is left queued', rows.every((m) => m.status === 'sent' || m.status === 'failed'));
  shown = (await admin.get(first.page)).text;
  t.check('the page shows the final numbers', new RegExp(`<dt>Sent</dt><dd>${expected}</dd>`).test(shown) && /<dt>Remaining<\/dt><dd>0<\/dd>/.test(shown) && !shown.includes('Continue Sending'));
  const audits = await sql(`select summary from core.audit_log where table_name = 'donor_update' and record_id = ? and action = 'send' order by id`, [String(first.id)]);
  t.check('the audit log has the continuation and the finish', audits.some((a) => /Continued sending/.test(a.summary)) && audits.some((a) => /Finished sending/.test(a.summary) && a.summary.includes(`${expected} sent`)), JSON.stringify(audits.map((a) => a.summary)));
  // Each email carries that subscriber's own unsubscribe link.
  const sample = (await sql(`select m.body, m.contact_id from crm.email_message m where m.donor_update_id = ? and m.status = 'sent' limit 1`, [first.id]))[0];
  t.check('each sent email holds its own unsubscribe link', sample.body.includes(updates.unsubscribeUrl(sample.contact_id)));
  // Continue on a finished newsletter changes nothing.
  await admin.post(`${first.page}/continue`, { _csrf: await admin.token(first.page) });
  t.check('pressing Continue on a finished newsletter sends nothing more', (await emails(first.id)).length === rows.length);

  // ------------------------------------------------------------ 2. a normal send through the pages, with a double click
  const second = await approvedNewsletter('Double click send');
  const sendPage = `${second.page}/send`;
  const fields = await h.formFields(admin, sendPage, sendPage);
  const twice = await Promise.all([admin.post(sendPage, fields), admin.post(sendPage, fields)]);
  t.check('Send answers both clicks with a redirect', twice.every((r) => r.status >= 300 && r.status < 400), twice.map((r) => r.status).join(','));
  t.check('it finishes as "Sent"', (await waitFor(second.id, 'sent')) === 'sent');
  const sentRows = await emails(second.id);
  const nowSubscribed = (await sql('select count(*)::int n from crm.contact where newsletter_opt_in_at is not null and archived_at is null and erased_at is null'))[0].n;
  t.check('a double click on Send emails each subscriber once', sentRows.length === nowSubscribed && sentRows.every((m) => m.status === 'sent') && new Set(sentRows.map((m) => m.contact_id)).size === nowSubscribed, `${sentRows.length} emails for ${nowSubscribed} subscribers`);
  const again = await admin.post(sendPage, { _csrf: await admin.token(second.page) });
  t.check('a sent newsletter cannot be sent again', again.status >= 300 && again.status < 400 && (await emails(second.id)).length === nowSubscribed);

  // Two different people pressing Send at the same moment: still one email each.
  const third = await approvedNewsletter('Two senders');
  const editor = await h.staff('editor.demo@example.org');
  const [fa, fe] = await Promise.all([h.formFields(admin, `${third.page}/send`, `${third.page}/send`), h.formFields(editor, `${third.page}/send`, `${third.page}/send`)]);
  await Promise.all([admin.post(`${third.page}/send`, fa), editor.post(`${third.page}/send`, fe)]);
  await waitFor(third.id, 'sent');
  const thirdRows = await emails(third.id);
  t.check('two people pressing Send at once: each subscriber is emailed once', thirdRows.length === nowSubscribed && new Set(thirdRows.map((m) => m.contact_id)).size === nowSubscribed, `${thirdRows.length} emails for ${nowSubscribed} subscribers`);

  // A test send is separate: it is not counted as one of the newsletter's emails.
  const fourth = await approvedNewsletter('Test send');
  await h.submitForm(admin, fourth.page, `${fourth.page}/send-test`, {});
  const tests = await sql(`select donor_update_id, subject from crm.email_message where email_type = 'donor_update' and subject like '[TEST]%' order by id desc limit 1`);
  t.check('"Send test to me" sends one test email that is not part of the send', tests.length === 1 && tests[0].donor_update_id === null && (await status(fourth.id)) === 'approved', JSON.stringify(tests));
});
