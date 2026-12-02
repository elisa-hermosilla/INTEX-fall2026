// SEC-05 (High): erasing a contact removes the person's name, email and phone
// from EVERYWHERE the app stores them: the contact, inquiries, notes, email
// subjects and bodies, the audit log (the one allowed rewrite), university
// applications, and the link to their organization. Afterwards the contact
// is closed and read-only.
//
// The test builds up a contact the way real use does (a public inquiry, staff
// edits, notes, an owner, a reply, a university application), erases it, and
// then searches every text and JSON column of every table for the person.

const t = require('./lib')(__filename);

const FIRST = 'Zebediah';
const LAST = 'Quillfeather';
const EMAIL = 'zeb.quillfeather@example.org';
const PHONE = '+677 555 0199';
const ORG = 'Quillfeather Family Trust';
const TEAM = 'Team Quillfeather Tanks';

// Every row of every text-like column in the app's schemas that mentions any of the words.
async function findEverywhere(sql, words) {
  const columns = await sql(`
    select table_schema s, table_name t, column_name c
    from information_schema.columns
    where table_schema in ('core','field','crm','cms','uni','public')
      and data_type in ('text','character varying','json','jsonb','character')
      and table_name not in ('session','form_submission','knex_migrations','knex_migrations_lock')`);
  const hits = [];
  for (const col of columns) {
    for (const word of words) {
      const rows = await sql(`select count(*)::int n from "${col.s}"."${col.t}" where "${col.c}"::text ilike ?`, [`%${word}%`]);
      if (rows[0].n) hits.push(`${col.s}.${col.t}.${col.c} has "${word}" in ${rows[0].n} row(s)`);
    }
  }
  return hits;
}

t.run(async ({ client, signIn, sql }) => {
  // --- a public inquiry creates the contact and its organization
  const visitor = client();
  const options = {
    type: (await sql(`select id from crm.inquiry_type where code = 'donor'`))[0].id,
    region: (await sql('select id from crm.region order by id limit 1'))[0].id,
    pillar: (await sql('select id from core.pillar order by id limit 1'))[0].id,
    support: (await sql('select id from crm.support_type order by id limit 1'))[0].id,
    giving: (await sql('select id from crm.giving_range order by id limit 1'))[0].id,
  };
  const sent = await visitor.post('/get-involved', {
    inquiry_type: 'donor', name: `${FIRST} ${LAST}`, email: EMAIL, phone: PHONE, organization: ORG, job_title: 'Trustee',
    region: String(options.region), pillars: String(options.pillar), support: String(options.support), giving_range: String(options.giving),
    message: `Hello, this is ${FIRST} ${LAST}. Please call me on ${PHONE}.`, consent: 'yes', newsletter: 'yes', source_page: '/get-involved',
  });
  t.check('a public inquiry is accepted', sent.status === 303 || sent.status === 302, `${sent.status} ${sent.text.slice(0, 120).replace(/\s+/g, ' ')}`);
  // The follow-up (triage, auto-reply, owner) runs in the background.
  let contact = null;
  for (let i = 0; i < 40 && !contact; i += 1) {
    await new Promise((r) => { setTimeout(r, 250); });
    contact = (await sql('select * from crm.contact where lower(email) = ?', [EMAIL]))[0] || null;
  }
  t.check('the contact exists', Boolean(contact));
  if (!contact) return;
  await new Promise((r) => { setTimeout(r, 1500); });

  // --- staff work on it
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const page = `/admin/contacts/${contact.id}`;
  const editor = (await sql(`select id from core.staff_user where email = 'editor.demo@example.org'`))[0].id;
  await admin.submit(`${page}/owner`, { owner: String(editor) }, `${page}/owner`);
  await admin.submit(`${page}/notes`, { body: `Spoke with ${FIRST} ${LAST} by phone on ${PHONE}.` }, `${page}/notes/new`);
  const noteId = (await sql('select id from crm.contact_note where contact_id = ? and author_user_id is not null order by id desc limit 1', [contact.id]))[0];
  if (noteId) await admin.submit(`${page}/notes/${noteId.id}/delete`, {}, page);
  await admin.submit(`${page}/notes`, { body: `${LAST} prefers email.` }, `${page}/notes/new`);

  // --- a university application with the same email
  const problem = (await sql(`select p.id from uni.open_problem p join uni.problem_status s on s.id = p.problem_status_id where s.code = 'open' order by p.id limit 1`))[0];
  if (problem) {
    const apply = await client().post(`/university-projects/${problem.id}/apply`, {
      team_name: TEAM, university: 'Quillfeather University', program: 'Engineering', team_size: '4', lead_name: `${FIRST} ${LAST}`, lead_email: EMAIL,
      proposal: `${FIRST} ${LAST} and three classmates would design and test a low-cost first-flush filter for rainwater tanks over one semester.`, consent: 'yes',
    });
    t.check('a university application from the same person is accepted', [302, 303].includes(apply.status), `${apply.status} ${apply.text.slice(0, 160).replace(/\s+/g, ' ')}`);
    await new Promise((r) => { setTimeout(r, 1200); });
  }

  const before = await findEverywhere(sql, [LAST, EMAIL, '555 0199']);
  t.check('before the erase, the person is in many places', before.length >= 5, `${before.length} places`);
  const hadAudit = before.some((h) => h.startsWith('core.audit_log'));
  const hadSubject = before.some((h) => h.startsWith('crm.email_message.subject'));
  t.check('...including the audit log and an email subject (the two the old erase missed)', hadAudit && hadSubject, before.filter((h) => /audit_log|subject/.test(h)).join('; '));

  // --- erase
  const refused = await admin.submit(`${page}/erase`, { confirm: 'erase please' }, page);
  t.check('erase needs the exact word', refused.status === 302 && (await sql('select erased_at from crm.contact where id = ?', [contact.id]))[0].erased_at === null);
  const erase = await admin.submit(`${page}/erase`, { confirm: 'ERASE' }, page);
  t.check('erase is accepted', erase.status === 302, String(erase.status));

  const after = await findEverywhere(sql, [LAST, FIRST, EMAIL, '555 0199', 'Quillfeather University', TEAM]);
  // The organization itself is not personal data and is kept (the app offers to archive it).
  const personal = after.filter((h) => !h.startsWith('crm.organization.name'));
  t.check('after the erase, the person is nowhere in the database', personal.length === 0, personal.join('; '));
  t.check('the organization record is kept', after.some((h) => h.startsWith('crm.organization.name')));

  const row = (await sql(`select c.first_name, c.last_name, c.email, c.phone, c.organization_id, c.region_id, c.owner_user_id, c.erased_at, s.code status
                          from crm.contact c join crm.contact_status s on s.id = c.contact_status_id where c.id = ?`, [contact.id]))[0];
  t.check('the contact row is neutral, closed and unlinked', row.first_name === 'Erased' && row.last_name === 'contact' && row.phone === null && row.organization_id === null && row.region_id === null && row.owner_user_id === null && row.status === 'closed' && Boolean(row.erased_at), JSON.stringify(row));

  const log = (await sql(`select summary from core.audit_log where action = 'erase' and record_id = ? order by id desc limit 1`, [String(contact.id)]))[0];
  t.check('one new audit entry records the erase and how many entries it rewrote', Boolean(log) && /rewrote [1-9][0-9]* earlier log entr/.test(log.summary), log && log.summary);
  const kept = (await sql(`select count(*)::int n from core.audit_log where record_id = ? and table_name = 'contact'`, [String(contact.id)]))[0].n;
  t.check('the earlier audit entries still exist (rewritten, not deleted)', kept >= 2, `${kept} entries about the contact`);
  const app = (await sql('select team_name, university, proposal, (select count(*) from uni.application_score sc where sc.application_id = a.id)::int scores from uni.application a where contact_id = ?', [contact.id]))[0];
  if (app) t.check('the university application is kept without the team\'s words', app.team_name.startsWith('Erased') && app.university === 'Erased' && app.proposal === 'Erased', JSON.stringify(app));

  // --- the pages
  const shown = await admin.get(page);
  // The organization's own name (kept, and shown once in the archive offer) happens to contain the surname.
  const personOnPage = shown.text.split(ORG).join('');
  t.check('the contact page no longer shows the name anywhere', shown.status === 200 && !personOnPage.includes(LAST) && !personOnPage.includes(FIRST), String(shown.status));
  t.check('...and offers to archive the organization that has no contacts left', shown.text.includes('Archive the organization') && shown.text.includes(ORG));
  const auditPage = await admin.get(`/admin/audit?q=${LAST}`);
  t.check('the Audit Log search no longer finds the person', auditPage.status === 200 && !auditPage.text.includes(`${FIRST} ${LAST}`));

  // --- read-only afterwards
  const token = await admin.token('/admin/users');
  const owner = await admin.post(`${page}/owner`, { owner: String(editor), _csrf: token });
  const status = await admin.post(`${page}/status`, { status: 'new', _csrf: token });
  const note = await admin.post(`${page}/notes`, { body: 'a note on an erased contact', _csrf: token });
  t.check('an erased contact cannot be given an owner, a status or a note', owner.status === 404 && status.status === 404 && note.status === 404, `${owner.status} ${status.status} ${note.status}`);
  const still = (await sql('select owner_user_id, (select count(*) from crm.contact_note n where n.contact_id = c.id and n.body like ?)::int notes from crm.contact c where id = ?', ['a note on an erased%', contact.id]))[0];
  t.check('...and nothing was changed by trying', still.owner_user_id === null && still.notes === 0);

  // --- it no longer counts as open or overdue anywhere
  await sql(`update crm.inquiry set submitted_at = now() - interval '30 days' where contact_id = ?`, [contact.id]);
  const dash = await admin.get('/admin');
  t.check('its unanswered inquiry does not show on the dashboard', dash.status === 200 && !dash.text.includes('Erased contact'));

  // --- the audit log is still protected after the erase
  let blocked = false;
  try { await t.knex.raw(`update core.audit_log set summary = 'x' where id = (select max(id) from core.audit_log)`); } catch (err) { blocked = /append-only/.test(err.message); }
  t.check('the audit log refuses changes again once the erase is over', blocked);
});
