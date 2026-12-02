// ENT-02 (High): two reviewers deciding the same thing in the same moment.
//
// Before v0.4 the change request was read before the transaction and never
// locked, so both reviewers "succeeded": two opposite conflict resolutions
// left the entry with values neither had chosen, and Accept pressed together
// with Reject left a rejected request on a changed entry. Approve + Reject +
// Approve on one entry all reported success, with three audit rows.
//
// Now every decision locks the row and reads the state again, so exactly one
// wins and the other is told "Already decided by [name]" / "Already approved
// by [name]". Each case is run several times, truly in parallel.

const crypto = require('node:crypto');

const t = require('./lib')(__filename);
const ROUNDS = 4;

t.run(async ({ client, signIn, sql }) => {
  const worker = client();
  await signIn(worker, 'field.demo@example.org', { next: '/app/' });
  const api = (method, path, body) => worker.send(method, path, { headers: { 'x-requested-with': 'srca-app' }, json: body });
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const editor = client();
  await signIn(editor, 'editor.demo@example.org');
  const names = { admin: 'Alex', editor: '' };
  const who = await sql(`select email, first_name || ' ' || last_name as name from core.staff_user where email in ('admin.demo@example.org', 'editor.demo@example.org')`);
  names.admin = who.find((u) => u.email.startsWith('admin')).name;
  names.editor = who.find((u) => u.email.startsWith('editor')).name;

  const boot = JSON.parse((await api('GET', '/app/api/bootstrap')).text);
  const project = boot.projects.find((p) => p.type === 'project');
  const today = new Date().toISOString().slice(0, 10);
  const entryRow = async (id) => (await sql(`select e.people_served, e.note, e.version, rs.code as status from field.field_entry e join field.review_status rs on rs.id = e.review_status_id where e.id = ?`, [id]))[0];
  const requestRow = async (id) => (await sql(`select s.code as status, r.resolved_by from field.entry_edit_request r join field.edit_request_status s on s.id = r.status_id where r.id = ?`, [id]))[0];

  let serial = 0;
  async function newEntry(people = 20) {
    const id = crypto.randomUUID();
    serial += 1;
    // A different date each time, so the entries are not flagged as duplicates of each other.
    const date = new Date(Date.now() - (serial + 2) * 86400000).toISOString().slice(0, 10);
    const res = await api('PUT', `/app/api/entries/${id}`, { project_id: project.id, entry_type: 'people_served', entry_date: date, people_served: people, note: 'original note', recorded_at: new Date().toISOString(), expected_photos: 0 });
    if (res.status !== 200) throw new Error(`could not create an entry: ${res.status} ${res.text}`);
    await sql('update field.field_entry set possible_duplicate_of_id = null where id = ?', [id]);
    return { id, date };
  }
  async function newRequest(entry, { baseVersion = 1, people = 25, note = "worker's note" } = {}) {
    const id = crypto.randomUUID();
    const res = await api('PUT', `/app/api/edit-requests/${id}`, { entry_id: entry.id, base_version: baseVersion, project_id: project.id, entry_date: entry.date, people_served: people, note, reason: 'Counted again.' });
    return { id, status: res.status };
  }
  // The hidden fields of the first form on a page that posts to `action`.
  async function formFields(who2, pageUrl, action) {
    const html = (await who2.get(pageUrl)).text;
    const start = html.indexOf(`action="${action}"`);
    const piece = start < 0 ? html : html.slice(html.lastIndexOf('<form', start), html.indexOf('</form>', start));
    const fields = {};
    for (const m of piece.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)) fields[m[1]] = m[2];
    if (!fields._csrf) fields._csrf = (html.match(/name="_csrf" value="([^"]*)"/) || [])[1];
    return fields;
  }
  // The message a reviewer sees after their POST (the page they are sent to).
  const messageAfter = async (who2, res) => (res.location ? (await who2.get(res.location)).text : res.text);

  // --- 1. Two opposite conflict resolutions at once
  let clean = 0;
  let told = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const entry = await newEntry(20);
    // A reviewer edit (20 -> 22) makes the worker's request (20 -> 25, written against version 1) a conflict.
    const editPage = `/admin/entries/${entry.id}/edit`;
    await admin.submit(editPage, { project_id: String(project.id), entry_date: entry.date, people_served: '22', note: 'reviewer note', latitude: '', longitude: '' }, editPage);
    const request = await newRequest(entry, { baseVersion: 1 });
    const page = `/admin/edit-requests/${request.id}`;
    if ((await requestRow(request.id)).status !== 'conflict') throw new Error('setup: the request is not a conflict');
    const [a, e] = await Promise.all([formFields(admin, page, `${page}/resolve`), formFields(editor, page, `${page}/resolve`)]);
    const [ra, re] = await Promise.all([
      admin.post(`${page}/resolve`, { ...a, pick_people_served: 'requested', pick_note: 'requested' }),
      editor.post(`${page}/resolve`, { ...e, pick_people_served: 'current', pick_note: 'current' }),
    ]);
    const [ma, me] = await Promise.all([messageAfter(admin, ra), messageAfter(editor, re)]);
    const final = await entryRow(entry.id);
    const adminWon = final.people_served === 25 && final.note === "worker's note";
    const editorWon = final.people_served === 22 && final.note === 'reviewer note';
    const merges = (await sql(`select count(*)::int n from core.audit_log where action = 'merge_request' and record_id = ?`, [entry.id]))[0].n;
    if ((adminWon || editorWon) && merges === 1) clean += 1;
    const loserPage = adminWon ? me : ma;
    if (loserPage.includes(`Already decided by ${adminWon ? names.admin : names.editor}`)) told += 1;
    if (!(adminWon || editorWon)) console.log(`   round ${round}: entry ended as ${JSON.stringify(final)}, ${merges} merge rows`);
  }
  t.check(`opposite conflict choices at once: the entry holds one reviewer's choices, never a mix (${ROUNDS} rounds)`, clean === ROUNDS, `${clean} of ${ROUNDS}`);
  t.check('...and the second reviewer is told "Already decided by [name]"', told === ROUNDS, `${told} of ${ROUNDS}`);

  // --- 2. Accept and Reject pressed together
  let consistent = 0;
  let toldSecond = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const entry = await newEntry(20);
    const request = await newRequest(entry);
    const page = `/admin/edit-requests/${request.id}`;
    const [a, e] = await Promise.all([formFields(admin, page, `${page}/accept`), formFields(editor, page, `${page}/reject`)]);
    const [ra, re] = await Promise.all([admin.post(`${page}/accept`, a), editor.post(`${page}/reject`, { ...e, resolution_note: 'Not needed.' })]);
    const [ma, me] = await Promise.all([messageAfter(admin, ra), messageAfter(editor, re)]);
    const final = await entryRow(entry.id);
    const req = await requestRow(request.id);
    const accepted = req.status === 'merged' && final.people_served === 25;
    const rejected = req.status === 'rejected' && final.people_served === 20;
    if (accepted || rejected) consistent += 1;
    else console.log(`   round ${round}: request ${req.status}, entry ${JSON.stringify(final)}`);
    if ((accepted ? me : ma).includes('Already decided by')) toldSecond += 1;
  }
  t.check(`Accept and Reject at once: the request and the entry agree (${ROUNDS} rounds)`, consistent === ROUNDS, `${consistent} of ${ROUNDS}`);
  t.check('...and the second reviewer is told "Already decided by [name]"', toldSecond === ROUNDS, `${toldSecond} of ${ROUNDS}`);

  // --- 3. Approve + Reject + Approve on one entry
  const admin2 = client();
  await sql(`delete from crm.email_message where email_type = 'mfa_code' and to_email = 'admin.demo@example.org'`);
  await signIn(admin2, 'admin.demo@example.org');
  let oneDecision = 0;
  let othersTold = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const entry = await newEntry(10 + round);
    const page = `/admin/entries/${entry.id}`;
    const [f1, f2, f3] = await Promise.all([formFields(admin, page, `${page}/approve`), formFields(editor, page, `${page}/approve`), formFields(admin2, page, `${page}/approve`)]);
    const answers = await Promise.all([
      admin.post(`${page}/approve`, f1),
      editor.post(`${page}/reject`, { ...f2, review_note: 'Wrong village.' }),
      admin2.post(`${page}/approve`, f3),
    ]);
    const pages = await Promise.all([messageAfter(admin, answers[0]), messageAfter(editor, answers[1]), messageAfter(admin2, answers[2])]);
    const decisions = await sql(`select action from core.audit_log where record_id = ? and action in ('approve_entry', 'reject_entry')`, [entry.id]);
    const final = await entryRow(entry.id);
    const matches = decisions.length === 1 && ((decisions[0].action === 'approve_entry' && final.status === 'approved') || (decisions[0].action === 'reject_entry' && final.status === 'rejected'));
    if (matches) oneDecision += 1;
    else console.log(`   round ${round}: ${decisions.length} decisions, final ${final.status}`);
    if (pages.filter((p) => /Already (approved|rejected) by /.test(p)).length === 2) othersTold += 1;
  }
  t.check(`Approve + Reject + Approve at once: one decision is recorded and it is the entry's status (${ROUNDS} rounds)`, oneDecision === ROUNDS, `${oneDecision} of ${ROUNDS}`);
  t.check('...and the other two are told "Already approved by [name]" or "Already rejected by [name]"', othersTold === ROUNDS, `${othersTold} of ${ROUNDS}`);

  // --- 4. A double click on Approve (the same form twice) is one approval
  const single = await newEntry(33);
  const singlePage = `/admin/entries/${single.id}`;
  const fields = await formFields(admin, singlePage, `${singlePage}/approve`);
  const twice = await Promise.all([admin.post(`${singlePage}/approve`, fields), admin.post(`${singlePage}/approve`, fields)]);
  const approvals = (await sql(`select count(*)::int n from core.audit_log where record_id = ? and action = 'approve_entry'`, [single.id]))[0].n;
  t.check('a double click on Approve approves once, and both clicks land on the same page', approvals === 1 && twice[0].location === twice[1].location, `${approvals} audit rows; ${twice[0].location} / ${twice[1].location}`);

  // --- 5. Two change requests for one entry in the same moment: the second is a conflict
  let asDesigned = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const entry = await newEntry(20);
    const [r1, r2] = await Promise.all([newRequest(entry, { people: 30 }), newRequest(entry, { people: 40 })]);
    const statuses = [(await requestRow(r1.id)).status, (await requestRow(r2.id)).status].sort();
    if (statuses.join(',') === 'conflict,pending') asDesigned += 1;
    else console.log(`   round ${round}: ${statuses.join(', ')} (answers ${r1.status}, ${r2.status})`);
  }
  t.check(`two change requests for one entry at once: one waits, the other is a conflict (${ROUNDS} rounds)`, asDesigned === ROUNDS, `${asDesigned} of ${ROUNDS}`);
});
