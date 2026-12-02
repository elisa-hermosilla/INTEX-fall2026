// PUB-03 and LOAD-12 (public forms): a double click, a retry or twenty posts at
// the same moment must not give error pages or duplicates.
//   - the same new email posted at once: one contact, one inquiry, no error page;
//   - a double click on the Contact form (same one-time token): one inquiry;
//   - the same inquiry again within 60 seconds (no token at all): one inquiry;
//   - ten people naming the same new organization: one organization row;
//   - the same team applying twice to one problem is refused with a clear message.

const t = require('./lib')(__filename);

t.run(async ({ client, sql, knex }) => {
  const inquiries = require('../../src/services/inquiries');
  const form = (extra = {}) => ({ inquiry_type: 'question', name: 'Parallel Person', email: 'parallel.person@example.org', message: 'The same words every time.', consent: 'yes', ...extra });
  const count = async (table, where = '') => (await sql(`select count(*)::int n from ${table} ${where}`))[0].n;

  // --- 10 identical posts at once over HTTP (ten is the hourly allowance of one form)
  const visitors = Array.from({ length: 10 }, () => client());
  const results = await Promise.all(visitors.map((v) => v.post('/get-involved', form())));
  const statuses = results.map((r) => r.status);
  t.check('ten simultaneous identical posts all get the confirmation redirect (no error page)', statuses.every((s) => s === 303), statuses.join(','));
  await new Promise((resolve) => { setTimeout(resolve, 500); });
  t.check('they made one contact', (await count('crm.contact', "where lower(email) = 'parallel.person@example.org'")) === 1);
  t.check('...and one inquiry', (await count('crm.inquiry i join crm.contact c on c.id = i.contact_id', "where c.email = 'parallel.person@example.org'")) === 1);
  t.check('...and one auto-reply', (await count('crm.email_message', "where to_email = 'parallel.person@example.org' and email_type = 'auto_reply'")) <= 1);

  // --- 20 identical calls at once straight into the intake service
  const { values } = await inquiries.validate({ ...form({ email: 'twenty.at.once@example.org' }), source_page: '/x' });
  const settled = await Promise.allSettled(Array.from({ length: 20 }, () => inquiries.create(values, null)));
  t.check('twenty simultaneous intake calls produce no error', settled.every((s) => s.status === 'fulfilled'), settled.filter((s) => s.status === 'rejected').map((s) => s.reason.message).join('; '));
  t.check('...one contact', (await count('crm.contact', "where lower(email) = 'twenty.at.once@example.org'")) === 1);
  t.check('...one inquiry (identical inquiries within 60 seconds collapse)', (await count('crm.inquiry i join crm.contact c on c.id = i.contact_id', "where c.email = 'twenty.at.once@example.org'")) === 1);
  // A different message from the same address is a different inquiry.
  const other = await inquiries.validate({ ...form({ email: 'twenty.at.once@example.org', message: 'A different question.' }), source_page: '/x' });
  await inquiries.create(other.values, null);
  t.check('a different message from the same address is kept as a second inquiry', (await count('crm.inquiry i join crm.contact c on c.id = i.contact_id', "where c.email = 'twenty.at.once@example.org'")) === 2);

  // --- ten people naming the same new organization
  const orgs = await Promise.allSettled(
    Array.from({ length: 10 }, async (_, i) => {
      const v = await inquiries.validate({ inquiry_type: 'business', name: `Org Person ${i}`, email: `org.person.${i}@example.org`, organization: i % 2 ? 'Racing Partners Ltd' : 'racing partners ltd', region: String((await knex('region').first('id')).id), pillars: String((await knex('pillar').first('id')).id), support: String((await knex('support_type').first('id')).id), message: `Hello from ${i}`, consent: 'yes' }, {});
      return inquiries.create(v.values, null);
    })
  );
  t.check('ten inquiries naming one new organization all succeed', orgs.every((s) => s.status === 'fulfilled'), orgs.filter((s) => s.status === 'rejected').map((s) => s.reason.message).join('; '));
  t.check('...and make one organization (names compared in lower case)', (await count('crm.organization', "where lower(name) = 'racing partners ltd'")) === 1);

  // --- double click on Contact: the page's one-time token, sent twice at once
  const dc = client();
  const page = await dc.get('/contact');
  const token = (page.text.match(/name="_once" value="([^"]+)"/) || [])[1];
  t.check('the Contact form carries a one-time token', Boolean(token));
  t.check('the page with a token is never cached', /no-store/.test(page.headers.get('cache-control') || ''), page.headers.get('cache-control'));
  const body = { name: 'Double Clicker', email: 'double.click@example.org', message: 'I clicked twice.', consent: 'yes', _once: token };
  const twice = await Promise.all([dc.post('/contact', body), dc.post('/contact', body)]);
  t.check('both clicks are answered with the confirmation', twice.every((r) => r.status === 303 && r.location === '/contact/thanks'), twice.map((r) => r.status).join(','));
  t.check('a double click on Contact saves one inquiry', (await count('crm.inquiry i join crm.contact c on c.id = i.contact_id', "where c.email = 'double.click@example.org'")) === 1);
  const again = await dc.post('/contact', body);
  t.check('sending the same form again later is also ignored', again.status === 303 && (await count('crm.inquiry i join crm.contact c on c.id = i.contact_id', "where c.email = 'double.click@example.org'")) === 1);

  // The corrected form after a refused one still works with its new token.
  const mistake = await dc.post('/contact', { ...body, _once: undefined, email: 'bad', name: 'Fix Me' });
  t.check('a refused post shows the form again with the Error title', mistake.status === 422 && mistake.text.includes('<title>Error: Contact'), String(mistake.status));
  const newToken = (mistake.text.match(/name="_once" value="([^"]+)"/) || [])[1];
  const fixed = await dc.post('/contact', { name: 'Fix Me', email: 'fix.me@example.org', message: 'Now it is right.', consent: 'yes', _once: newToken });
  t.check('the corrected form is accepted', fixed.status === 303);

  // --- the same team applying twice to one problem
  const problem = await knex('open_problem as p').join('problem_status as s', 's.id', 'p.problem_status_id').where('s.code', 'open').whereNull('p.archived_at').first('p.id');
  const apply = { team_name: 'Double Team', university: 'Test University', team_size: '3', lead_name: 'Lead Person', lead_email: 'lead.person@example.org', proposal: 'We would build a small and careful solution and test it with staff.', consent: 'yes' };
  const first = await client().post(`/university-projects/${problem.id}/apply`, apply);
  t.check('a team can apply', first.status === 303, String(first.status));
  const second = await client().post(`/university-projects/${problem.id}/apply`, { ...apply, team_name: 'double team' });
  t.check('the same team applying again is refused with a clear message', second.status === 422 && /already applied/.test(second.text), String(second.status));
  t.check('...and only one application exists', (await count('uni.application', "where lower(team_name) = 'double team'")) === 1);
  const spaces = await client().post(`/university-projects/${problem.id}/apply`, { ...apply, team_size: '0x10', team_name: 'Hex Team', lead_email: 'hex@example.org' });
  t.check('a team size that is not plain digits is refused (ERR-06)', spaces.status === 422 && /digits only/.test(spaces.text), String(spaces.status));
});
