// v0.6: the follow-up of an inquiry sends each email once, whatever happens
// to the AI.
//
// The bug (found on AWS, Dec 2): with the AI failing, no triage row was
// written, so the recovery job saw the inquiry as "never followed up" every
// 10 minutes and re-sent the auto-reply and the owner email each time.
//
// Covered here: recovery run many times while the AI fails; the limit of
// three triage attempts and its one note; two copies of the app recovering at
// once; a new inquiry stays Unassigned; a returning contact's owner is emailed
// once; an empty email is refused; the AI key is checked at start; admins see
// AI failures on the dashboard.

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const inquiries = require('../../src/services/inquiries');
  const email = require('../../src/email');
  // Tests run with AI_MODE=mock. Replacing the mock's triage makes "the AI is
  // down" happen on demand; everything around it (the call log, the counting)
  // is the real code.
  const mock = require('../../src/ai/mock');
  const realTriage = mock.triage;
  let calls = 0;
  const aiDown = () => { mock.triage = async () => { calls += 1; throw new Error('401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"}}'); }; };
  const aiUp = () => { mock.triage = realTriage; };

  const editor = (await sql(`select id, email from core.staff_user where email = 'editor.demo@example.org'`))[0];
  const newContact = async (emailAddress, ownerId = null) => (await sql(`insert into crm.contact (first_name, last_name, email, contact_status_id, owner_user_id)
    values ('Follow', 'Once', ?, (select id from crm.contact_status where code = 'new'), ?) returning id`, [emailAddress, ownerId]))[0].id;
  const newInquiry = async (contactId, age = '10 minutes') => (await sql(`insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at, submitted_at)
    values (?, (select id from crm.inquiry_type where code = 'donor'), 'We would like to fund a clinic solar system.', '/get-involved', now(), now() - ?::interval) returning id`, [contactId, age]))[0].id;
  const state = async (id) => (await sql(`select
      (select count(*) from crm.ai_triage a where a.inquiry_id = i.id)::int triage,
      (select count(*) from crm.email_message m where m.inquiry_id = i.id and m.email_type = 'auto_reply')::int replies,
      (select count(*) from crm.email_message m where m.inquiry_id = i.id and m.email_type = 'owner_notification')::int notices,
      (select count(*) from crm.contact_note n where n.contact_id = i.contact_id and n.body = 'AI triage was unavailable; assign by hand.')::int gave_up,
      (select count(*) from crm.contact_note n where n.contact_id = i.contact_id and n.body = 'Auto-reply sent to submitter.')::int reply_notes,
      i.triage_attempts attempts, c.owner_user_id owner
    from crm.inquiry i join crm.contact c on c.id = i.contact_id where i.id = ?`, [id]))[0];
  // Recovery waits 10 minutes between triage attempts; the test moves the clock instead of waiting.
  // (Every inquiry moves, because the demo data has other recent inquiries that recovery also looks at.)
  const tenMinutesLater = () => sql(`update crm.inquiry set triage_last_attempt_at = triage_last_attempt_at - interval '11 minutes'`);

  // ---------- the bug: the AI is down and the first follow-up runs, then recovery, again and again
  aiDown();
  const owned = await newInquiry(await newContact('owned.once@example.org', editor.id));
  await inquiries.afterCreate(owned);
  let now = await state(owned);
  t.check('with the AI down, the first follow-up still sends the auto-reply and tells the owner', now.replies === 1 && now.notices === 1 && now.triage === 0, JSON.stringify(now));
  t.check('the failed AI call is counted on the inquiry', now.attempts === 1, String(now.attempts));

  for (let run = 0; run < 6; run += 1) {
    await inquiries.recoverMissed();
    await tenMinutesLater();
  }
  const before = calls;
  await inquiries.recoverMissed();
  now = await state(owned);
  t.check('six recovery runs later: still exactly one auto-reply', now.replies === 1, String(now.replies));
  t.check('...and exactly one owner email', now.notices === 1, String(now.notices));
  t.check('...and one "Auto-reply sent" note', now.reply_notes === 1, String(now.reply_notes));
  t.check('recovery stopped asking the AI after 3 failed attempts in all', now.attempts === 3 && calls === before, `${now.attempts} attempts, ${calls - before} calls in a seventh run`);
  t.check('one note tells staff to assign by hand', now.gave_up === 1, String(now.gave_up));

  // ---------- an inquiry whose follow-up never ran at all (restart at the wrong moment), AI still down
  const lost = await newInquiry(await newContact('lost.once@example.org'));
  await inquiries.recoverMissed();
  now = await state(lost);
  t.check('a missed inquiry gets its auto-reply although the AI is down', now.replies === 1 && now.triage === 0 && now.attempts === 1, JSON.stringify(now));
  t.check('a new inquiry stays Unassigned and nobody is emailed about it', now.owner === null && now.notices === 0, JSON.stringify(now));
  await inquiries.recoverMissed();
  now = await state(lost);
  t.check('a second run within 10 minutes does not ask the AI again', now.attempts === 1 && now.replies === 1, JSON.stringify(now));

  // ---------- the AI comes back: recovery triages, and sends nothing
  aiUp();
  await tenMinutesLater();
  await inquiries.recoverMissed();
  now = await state(lost);
  t.check('when the AI is back, recovery adds the triage', now.triage === 1, JSON.stringify(now));
  t.check('...without another email', now.replies === 1 && now.notices === 0, JSON.stringify(now));
  t.check('...and still without an owner (v0.6: staff assign)', now.owner === null, String(now.owner));

  // ---------- two copies of the app recovering at the same moment
  aiDown();
  const raced = await newInquiry(await newContact('raced.once@example.org', editor.id));
  const racedCalls = calls;
  await Promise.all([inquiries.recoverMissed(), inquiries.recoverMissed(), inquiries.recoverMissed()]);
  now = await state(raced);
  t.check('three copies at once: one auto-reply and one owner email', now.replies === 1 && now.notices === 1, JSON.stringify(now));
  t.check('...and the AI was asked once, not three times', calls - racedCalls === 1 && now.attempts === 1, `${calls - racedCalls} calls, ${now.attempts} attempts`);
  // The follow-up itself started twice for one inquiry (first run and recovery overlapping).
  const twice = await newInquiry(await newContact('twice.once@example.org', editor.id), '1 minute');
  await Promise.all([inquiries.afterCreate(twice, { reuseTriage: true }), inquiries.afterCreate(twice, { reuseTriage: true }), inquiries.afterCreate(twice, { reuseTriage: true })]);
  now = await state(twice);
  t.check('the follow-up started three times at once still sends each email once', now.replies === 1 && now.notices === 1, JSON.stringify(now));
  aiUp();

  // ---------- a new inquiry through the public form stays Unassigned
  await sql(`update crm.inquiry_type set default_owner_user_id = ? where code = 'question'`, [editor.id]);
  const visitor = client();
  const posted = await visitor.post('/contact', { name: 'Stays Unassigned', email: 'stays.unassigned@example.org', message: 'When is the next volunteer trip to Honiara?', consent: 'yes' });
  t.check('the public form accepts a message', [302, 303].includes(posted.status), String(posted.status));
  await inquiries.settle(20000);
  const fresh = (await sql(`select i.id from crm.inquiry i join crm.contact c on c.id = i.contact_id where c.email = 'stays.unassigned@example.org'`))[0];
  now = await state(fresh.id);
  t.check('it is triaged and answered', now.triage === 1 && now.replies === 1, JSON.stringify(now));
  t.check('it has no owner, although the AI suggested one and the type has a usual owner', now.owner === null && now.notices === 0, JSON.stringify(now));
  const audit = await sql(`select count(*)::int n from core.audit_log where summary like 'Automatically assigned%' and created_at > now() - interval '5 minutes'`);
  t.check('nothing is assigned automatically any more', audit[0].n === 0, String(audit[0].n));

  // ---------- an empty email is refused
  const empty = await email.send({ to: 'nobody@example.org', subject: 'Hello', text: '   ', html: '<p>x</p>', type: 'other' });
  const emptyRow = (await sql(`select status from crm.email_message where id = ?`, [empty.id]))[0];
  t.check('an email with an empty text part is not sent', empty.ok === false && emptyRow.status === 'failed', JSON.stringify({ ok: empty.ok, status: emptyRow.status }));
  const noHtml = await email.send({ to: 'nobody@example.org', subject: 'Hello', text: 'Hello', html: '', type: 'other' });
  t.check('...nor one with an empty HTML part', noHtml.ok === false, String(noHtml.ok));
  const noSubject = await email.send({ to: 'nobody@example.org', subject: '', text: 'Hello', html: '<p>Hello</p>', type: 'other' });
  t.check('...nor one with no subject', noSubject.ok === false, String(noSubject.ok));
  const fine = await email.send({ to: 'nobody@example.org', subject: 'Hello', text: 'Hello', html: '<p>Hello</p>', type: 'other' });
  t.check('an ordinary email still goes out', fine.ok === true);

  // ---------- the AI key is checked when the app starts
  const start = (extra) => spawnSync(process.execPath, ['-e', "require('./src/config')"], { cwd: path.join(__dirname, '../..'), env: { ...process.env, ...extra }, encoding: 'utf8' });
  const refused = (out, word) => out.status !== 0 && out.stderr.includes('ANTHROPIC_API_KEY') && out.stderr.includes(word);
  const key = `sk-ant-api03-${'A'.repeat(40)}`;
  t.check('AI_MODE=claude with no key refuses to start', refused(start({ AI_MODE: 'claude', ANTHROPIC_API_KEY: '' }), 'needs'));
  const json = start({ AI_MODE: 'claude', ANTHROPIC_API_KEY: `{"ANTHROPIC_API_KEY":"${key}"}` });
  t.check('...a key wrapped in JSON (the AWS mistake) refuses to start', refused(json, 'quote'), json.stderr.slice(0, 200));
  t.check('...and the message never shows the value', !json.stderr.includes(key));
  t.check('...a key with a line break refuses to start', refused(start({ AI_MODE: 'claude', ANTHROPIC_API_KEY: `${key}\n` }), 'line break'));
  t.check('...text that is not a key (an ARN) refuses to start', refused(start({ AI_MODE: 'claude', ANTHROPIC_API_KEY: 'arn:aws:secretsmanager:us-east-1:000000000000:secret:x-AbCdEf' }), 'sk-ant-'));
  t.check('...a key-shaped value starts', start({ AI_MODE: 'claude', ANTHROPIC_API_KEY: key }).status === 0);
  t.check('AI_MODE=mock needs no key', start({ AI_MODE: 'mock', ANTHROPIC_API_KEY: '' }).status === 0);

  // ---------- admins see on the dashboard how many triage calls worked
  // v0.7: the red "the AI service failed" notice of v0.6 became one line at
  // the bottom of the AI Triage Accuracy widget.
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const adminHome = (await admin.get('/admin')).text;
  const [dayCalls] = await sql(`select count(*)::int total, (count(*) filter (where status = 'ok'))::int ok from core.ai_call_log where feature = 'triage' and created_at > now() - interval '24 hours'`);
  const said = /AI Triage was successful (\d+) out of (\d+) times in the past 24 hours \((\d+)%\)\./.exec(adminHome.replace(/,/g, ''));
  t.check('the test made failed triage calls', dayCalls.total > dayCalls.ok, JSON.stringify(dayCalls));
  t.check('the admin dashboard says how many triage calls worked in the past 24 hours', said && Number(said[1]) === dayCalls.ok && Number(said[2]) === dayCalls.total && Number(said[3]) === Math.round((dayCalls.ok / dayCalls.total) * 100), said ? said[0] : 'no line');
  t.check('...inside the AI Triage Accuracy widget, with a link to the AI call log', (adminHome.split('data-ai-accuracy')[1] || '').split('</section>')[0].includes('data-triage-calls') && adminHome.includes('href="/admin/data/ai-calls"'));
  t.check('the red notice of v0.6 is gone', !adminHome.includes('data-ai-trouble') && !adminHome.includes('The AI service failed'));
  const staff = client();
  await signIn(staff, 'editor.demo@example.org');
  t.check('an editor does not see that line', !(await staff.get('/admin')).text.includes('data-triage-calls'));
  // ---------- who Assign preselects: the AI's suggestion, then the type's usual owner, then nobody
  const adminId = (await sql(`select id from core.staff_user where email = 'admin.demo@example.org'`))[0].id;
  const plain = await newInquiry(await newContact('preselect.once@example.org'), '3 days');
  const assignPage = async () => (await admin.get(`/admin/inquiries/${plain}/assign`)).text;
  const selected = (html) => (/<option value="(\d+)" selected>/.exec(html) || [])[1] || null;
  await sql(`update crm.inquiry_type set default_owner_user_id = null where code = 'donor'`);
  let html = await assignPage();
  t.check('Assign with no AI suggestion and no usual owner preselects nobody', selected(html) === null && !html.includes('usual owner for this type'), String(selected(html)));
  await sql(`update crm.inquiry_type set default_owner_user_id = ? where code = 'donor'`, [editor.id]);
  html = await assignPage();
  t.check('...with a usual owner for the type, that person is preselected, and the hint says why', selected(html) === String(editor.id) && html.includes('This is the usual owner for this type of inquiry.'), String(selected(html)));
  await sql(`insert into crm.ai_triage (inquiry_id, suggested_owner_user_id, decision) values (?, ?, 'pending')`, [plain, adminId]);
  html = await assignPage();
  t.check('...and an AI suggestion wins over the usual owner', selected(html) === String(adminId) && html.includes('The AI suggested this person.'), String(selected(html)));
  const allPage = (await admin.get('/admin/inquiries/assign-all?tab=unassigned')).text;
  const rowOf = (id) => (new RegExp(`name="row_${id}"[\\s\\S]*?</select>`).exec(allPage) || [''])[0];
  t.check('Assign All preselects the AI suggestion for that inquiry', rowOf(plain).includes(`<option value="${adminId}" selected>`));
  t.check('...and the usual owner for an inquiry the AI could not triage', rowOf(lost).includes('selected>') , rowOf(lost).slice(0, 80));

  await sql(`update core.ai_call_log set created_at = created_at - interval '2 days'`);
  t.check('with no triage calls in the past 24 hours the line says so', (await admin.get('/admin')).text.includes('No AI Triage calls in the past 24 hours.'));
});
