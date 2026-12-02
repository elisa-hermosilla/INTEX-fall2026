// ENT-01 (High): a newsletter must not keep, approve or send figures that no
// longer match the approved field entries.
//
// Before v0.4 the figures were saved once when the draft was created. An
// entry rejected or edited afterwards changed the public numbers but not the
// newsletter: it went out saying 1,059 while the data gave 745, with no
// warning, and its figure page still listed the rejected entry.
//
// Also here: ENT-08 (what two figures really count) and LOAD-09 (the source
// entry list is paged).

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const status = async (id) => (await sql('select status from cms.donor_update where id = ?', [id]))[0].status;
  const figure = async (id, label) => (await sql('select id, value::float as value, sort_order, (select count(*)::int from cms.update_figure_entry e where e.figure_id = f.id) as entries from cms.update_figure f where donor_update_id = ? and label = ?', [id, label]))[0];

  // A period that holds the demo entries.
  const range = (await sql(`select min(entry_date)::text as first, least(max(entry_date), current_date)::text as last from report.v_approved_entry`))[0];
  const made = await admin.submit('/admin/updates', { title: 'Figures test', start: range.first, end: range.last }, '/admin/updates/new');
  const page = made.location;
  const id = Number(String(page).split('/').pop());
  t.check('a newsletter is created', /^\/admin\/updates\/\d+$/.test(String(page)), `${made.status} ${page}`);

  const total = await figure(id, 'People served, total');
  const truth = async () => Number((await sql('select coalesce(sum(people_served), 0)::float as n from report.v_approved_entry where entry_date between ? and ?', [range.first, range.last]))[0].n);
  t.check('F1 "People served, total" equals the approved entries in the period', total.value === (await truth()) && total.value > 0, `${total.value} vs ${await truth()}`);

  let shown = await admin.get(page);
  t.check('a fresh draft shows no "figures have changed" warning', shown.status === 200 && !shown.text.includes('Figures have changed since this draft was created'));

  // --- reject one of the entries behind the figure
  const victim = (await sql(`select e.id, e.people_served from cms.update_figure_entry fe join field.field_entry e on e.id = fe.entry_id where fe.figure_id = ? and e.people_served > 0 order by e.people_served desc limit 1`, [total.id]))[0];
  const entryPage = `/admin/entries/${victim.id}`;
  await admin.submit(`${entryPage}/reject`, { review_note: 'Counted twice, rejecting for the test.', seen_status: 'approved' }, entryPage);
  const after = await truth();
  t.check('rejecting an approved entry lowers the true figure', after === total.value - victim.people_served, `${total.value} -> ${after}`);

  shown = await admin.get(page);
  const fmt = (n) => Number(n).toLocaleString('en-US');
  t.check('the newsletter page now says "Figures have changed since this draft was created"', shown.text.includes('Figures have changed since this draft was created'));
  t.check('...with the old and the new value', shown.text.includes(fmt(total.value)) && shown.text.includes(`→ ${fmt(after)}`), `${fmt(total.value)} → ${fmt(after)}`);
  t.check('...and a Refresh figures button', shown.text.includes('/refresh-figures') && shown.text.includes('Refresh Figures'));

  // Approve is blocked.
  await admin.submit(page, { title: 'Figures test', body: 'We served {{F1}} people.' }, page);
  const refused = await admin.submit(`${page}/approve`, {}, page);
  t.check('approving is refused while the figures differ', (await status(id)) === 'draft', `${refused.status} -> ${await status(id)}`);

  // The figure page lists only entries that still count.
  const figurePage = await admin.get(`${page}/figures/${total.id}`);
  t.check('the figure page no longer lists the rejected entry', figurePage.status === 200 && !figurePage.text.includes(`/admin/entries/${victim.id}"`));
  t.check('...and says the figure changed', figurePage.text.includes('Figures have changed since this draft was created'));

  // --- Refresh figures
  await admin.submit(`${page}/refresh-figures`, {}, page);
  const refreshed = await figure(id, 'People served, total');
  t.check('Refresh figures saves the new value under the same placeholder', refreshed.value === after && refreshed.id === total.id && refreshed.sort_order === total.sort_order, JSON.stringify(refreshed));
  t.check('...and the rejected entry is no longer linked to the figure', (await sql('select count(*)::int n from cms.update_figure_entry where figure_id = ? and entry_id = ?', [total.id, victim.id]))[0].n === 0);
  shown = await admin.get(page);
  t.check('the warning is gone after refreshing', !shown.text.includes('Figures have changed since this draft was created'));
  await admin.submit(`${page}/approve`, {}, page);
  t.check('now it can be approved', (await status(id)) === 'approved');

  // --- an entry is EDITED after approval of the newsletter: Send is blocked
  const edited = (await sql(`select e.id, e.people_served, e.project_id, e.entry_date::text as entry_date, e.note, e.latitude, e.longitude from cms.update_figure_entry fe join field.field_entry e on e.id = fe.entry_id where fe.figure_id = ? and e.people_served > 0 limit 1`, [total.id]))[0];
  const editPage = `/admin/entries/${edited.id}/edit`;
  const edit = await admin.submit(editPage, { project_id: String(edited.project_id), entry_date: edited.entry_date, people_served: String(edited.people_served + 5), note: edited.note || 'note', latitude: edited.latitude === null ? '' : String(edited.latitude), longitude: edited.longitude === null ? '' : String(edited.longitude) }, editPage);
  t.check('a reviewer edits an approved entry (+5 people)', edit.status >= 300 && edit.status < 400 && (await truth()) === after + 5, `${edit.status}, truth ${await truth()}`);

  const sendPage = await admin.get(`${page}/send`);
  const send = await admin.post(`${page}/send`, { _csrf: (sendPage.text.match(/name="_csrf" value="([^"]*)"/) || [])[1] });
  t.check('sending is refused while the figures differ', (await status(id)) === 'approved' && (await sql('select count(*)::int n from crm.email_message where donor_update_id = ?', [id]))[0].n === 0, `${send.status} -> ${await status(id)}`);
  shown = await admin.get(page);
  t.check('the approved newsletter shows the warning and no working Send link', shown.text.includes('Figures have changed since this draft was created') && !shown.text.includes(`href="${page}/send"`));

  await admin.submit(`${page}/refresh-figures`, {}, page);
  t.check('refreshing an approved newsletter with changed figures returns it to draft', (await status(id)) === 'draft' && (await figure(id, 'People served, total')).value === after + 5);
  await admin.submit(`${page}/approve`, {}, page);
  const sendForm = await admin.get(`${page}/send`);
  const once = (sendForm.text.match(/name="_once" value="([^"]*)"/) || [])[1];
  await admin.post(`${page}/send`, { _csrf: (sendForm.text.match(/name="_csrf" value="([^"]*)"/) || [])[1], _once: once });
  let state = await status(id);
  for (let i = 0; i < 40 && state !== 'sent'; i += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 250); });
    state = await status(id);
  }
  const mail = await sql(`select body from crm.email_message where donor_update_id = ? and status = 'sent' limit 1`, [id]);
  t.check('after approving again it is sent, with the current figure in the text', state === 'sent' && mail.length === 1 && mail[0].body.includes(`We served ${fmt(after + 5)} people.`), `${state}; ${mail[0] ? mail[0].body.slice(0, 120) : 'no email'}`);

  // A sent newsletter is a record: later changes to entries do not reopen it.
  await sql('update field.field_entry set people_served = people_served + 1 where id = ?', [edited.id]);
  shown = await admin.get(page);
  t.check('a sent newsletter shows no warning about later changes', shown.status === 200 && !shown.text.includes('Figures have changed since this draft was created'));

  // --- ENT-08: what two figures really count
  const second = await admin.submit('/admin/updates', { title: 'Meaning test', start: range.first, end: range.last }, '/admin/updates/new');
  const id2 = Number(String(second.location).split('/').pop());
  const businesses = await figure(id2, 'Active SR&C businesses (as of today)');
  const activeNow = (await sql(`select count(*)::int n from core.project p join core.project_type t on t.id = p.project_type_id where p.is_active and t.code = 'business'`))[0].n;
  t.check('"Active SR&C businesses" is labeled "as of today" and claims no source entries', businesses && businesses.value === activeNow && businesses.entries === 0, JSON.stringify(businesses));
  const storiesFigure = await figure(id2, 'New stories published');
  const publicNow = (await sql('select count(*)::int n from report.v_public_story where published_at::date between ? and ?', [range.first, range.last]))[0].n;
  t.check('"New stories published" counts the stories that are public now', storiesFigure.value === publicNow, `${storiesFigure.value} vs ${publicNow}`);
  // Hide one story by withdrawing consent on its entry: a new newsletter counts one fewer.
  if (publicNow > 0) {
    const story = (await sql('select source_entry_id from report.v_public_story where published_at::date between ? and ? limit 1', [range.first, range.last]))[0];
    await sql(`insert into field.entry_person (entry_id, full_name, consent_given_at, withdrawn_at) values (?, 'Withdrawn Person', now() - interval '2 days', now())`, [story.source_entry_id]);
    const shown2 = await admin.get(`/admin/updates/${id2}`);
    t.check('a story hidden by withdrawn consent makes the story figure "changed"', shown2.text.includes('Figures have changed since this draft was created') && shown2.text.includes('New stories published'));
  }

  // --- LOAD-09: the source entries are paged
  const figureList = await admin.get(`/admin/updates/${id2}/figures/${(await figure(id2, 'People served, total')).id}`);
  const rows = (figureList.text.match(/<td class="nowrap"><a href="\/admin\/entries\//g) || []).length;
  const linked = (await figure(id2, 'People served, total')).entries;
  t.check('the source entry list shows at most 50 rows a page', rows === Math.min(50, linked) && rows > 0, `${rows} rows of ${linked}`);
});
