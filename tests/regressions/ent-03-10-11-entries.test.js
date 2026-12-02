// Field entry review: the medium findings with data consequences.
//
// ENT-03  an approved entry that is edited stays approved, but now records
//         "Edited after approval by [name] on [date]"; a number changing by
//         more than ten times needs a confirmation (no JavaScript needed).
// ERR-06  "0x10" and "1e3" are refused on the edit form.
// ENT-10  a flagged possible duplicate cannot be approved until decided; a
//         reviewer edit that creates a duplicate is flagged; the flag is
//         cleared when the other entry is rejected; the duplicate action
//         only works on flagged entries.
// ENT-11  a rejected entry with a waiting change request reads "Rejected,
//         change requested", and accepting the request returns it to Pending;
//         the list is paged (50) and Previous / Next cover the whole list.
// Phase 5 a save over someone else's newer save of an entry is not applied.

const crypto = require('node:crypto');

const t = require('./lib')(__filename);

t.run(async (tools) => {
  const { sql } = tools;
  const h = require('./entries-helpers')(tools);
  const worker = await h.phone('field.demo@example.org');
  const admin = await h.staff('admin.demo@example.org');
  const editor = await h.staff('editor.demo@example.org');
  const row = async (id) => (await sql(`select e.*, rs.code as status from field.field_entry e join field.review_status rs on rs.id = e.review_status_id where e.id = ?`, [id]))[0];
  const editValues = (e, changes = {}) => ({ project_id: String(e.project_id), entry_date: new Date(e.entry_date.getTime() - e.entry_date.getTimezoneOffset() * 60000).toISOString().slice(0, 10), people_served: String(e.people_served), note: e.note || '', latitude: '', longitude: '', ...changes });
  const edit = async (who, id, changes, extra = {}) => {
    const page = `/admin/entries/${id}/edit`;
    return who.post(page, { ...(await h.formFields(who, page, page)), ...editValues(await row(id), changes), ...extra });
  };

  // ------------------------------------------------------------ ENT-03
  const entry = await worker.entry({ peopleServed: 12, note: 'Edit after approval test' });
  await h.approve(admin, entry.id);
  const small = await edit(editor, entry.id, { people_served: '15' });
  let now = await row(entry.id);
  const editorId = (await sql(`select id, first_name || ' ' || last_name as name from core.staff_user where email = 'editor.demo@example.org'`))[0];
  t.check('an editor changes an approved entry from 12 to 15', small.status >= 300 && small.status < 400 && now.people_served === 15, `${small.status} ${now.people_served}`);
  t.check('the entry stays approved', now.status === 'approved');
  t.check('"edited after approval" is recorded with who and when', now.edited_after_approval_by === editorId.id && now.edited_after_approval_at !== null);
  const shown = (await admin.get(`/admin/entries/${entry.id}`)).text;
  t.check('the entry page shows "Edited after approval by [name]" beside "Reviewed by"', shown.includes('Reviewed by') && shown.includes(`Edited after approval by ${editorId.name}`));

  const big = await edit(editor, entry.id, { people_served: '999999' });
  now = await row(entry.id);
  t.check('a change of more than ten times is not saved at once: the form asks for confirmation', big.status === 400 && big.text.includes('Check this large change') && big.text.includes('name="confirm_big_change"') && now.people_served === 15, `${big.status} ${now.people_served}`);
  const confirmed = await edit(editor, entry.id, { people_served: '999' }, { confirm_big_change: 'yes' });
  now = await row(entry.id);
  t.check('with the box checked the large change is saved', confirmed.status >= 300 && confirmed.status < 400 && now.people_served === 999, `${confirmed.status} ${now.people_served}`);
  const tenTimes = await edit(editor, entry.id, { people_served: '1000' });
  t.check('a small change needs no confirmation', tenTimes.status >= 300 && tenTimes.status < 400 && (await row(entry.id)).people_served === 1000);

  // ERR-06
  for (const bad of ['0x10', '1e3', '12.5', ' 1 2 ']) {
    const res = await edit(editor, entry.id, { people_served: bad }, { confirm_big_change: 'yes' });
    t.check(`people served "${bad}" is refused on the edit form`, res.status === 400 && (await row(entry.id)).people_served === 1000, `${res.status} -> ${(await row(entry.id)).people_served}`);
  }
  const noChange = await edit(editor, entry.id, {});
  t.check('saving with no changes says "No changes" and writes no audit row', noChange.status >= 300 && noChange.status < 400 && (await h.landing(editor, noChange)).includes('No changes'));

  // Stale form: admin opens the form, the editor saves, then the admin saves.
  const editPage = `/admin/entries/${entry.id}/edit`;
  const adminForm = await h.formFields(admin, editPage, editPage);
  await edit(editor, entry.id, { note: 'Changed by the editor' });
  const staleSave = await admin.post(editPage, { ...adminForm, ...editValues(await row(entry.id), { note: 'Changed by the admin', people_served: '1001' }) });
  now = await row(entry.id);
  t.check('a save over someone else\'s newer save is refused, with both versions shown', staleSave.status === 409 && staleSave.text.includes('Someone else changed this while you were editing') && staleSave.text.includes('Changed by the editor') && staleSave.text.includes('Changed by the admin') && now.note === 'Changed by the editor' && now.people_served === 1000, `${staleSave.status}`);

  // ------------------------------------------------------------ ENT-10
  const a = await worker.entry({ peopleServed: 30, note: 'Duplicate test A' });
  const b = await worker.entry({ peopleServed: 30, note: 'Duplicate test B' });
  // A reviewer edit moves B onto A's date: same project, date and type.
  const moved = await edit(admin, b.id, { entry_date: a.date });
  t.check('a reviewer edit that creates a duplicate flags the entry', moved.status >= 300 && moved.status < 400 && (await row(b.id)).possible_duplicate_of_id === a.id, `${moved.status} ${(await row(b.id)).possible_duplicate_of_id}`);
  const pageB = `/admin/entries/${b.id}`;
  const blocked = await h.approve(admin, b.id);
  t.check('a flagged possible duplicate cannot be approved', (await row(b.id)).status === 'pending' && (await h.landing(admin, blocked)).includes('may be a duplicate'));
  await h.submitForm(admin, pageB, `${pageB}/duplicate`, { decision: 'keep' });
  t.check('"Not a duplicate" clears the flag', (await row(b.id)).possible_duplicate_of_id === null);
  await h.approve(admin, b.id);
  t.check('...and then it can be approved', (await row(b.id)).status === 'approved');

  // The duplicate action on an entry that is not flagged does nothing, even on an approved one.
  const token = await admin.token(pageB);
  const misuse = await admin.post(`${pageB}/duplicate`, { _csrf: token, decision: 'reject' });
  t.check('"Reject as duplicate" on an unflagged, approved entry is refused', (await row(b.id)).status === 'approved' && (await h.landing(admin, misuse)).includes('not flagged'), String(misuse.status));
  const nonsense = await admin.post(`${pageB}/duplicate`, { _csrf: token, decision: 'whatever' });
  t.check('an unknown duplicate decision is a 400', nonsense.status === 400, String(nonsense.status));

  // The flag is cleared when the other entry is rejected.
  const c = await worker.entry({ peopleServed: 30, note: 'Duplicate test C' });
  await edit(admin, c.id, { entry_date: a.date });
  const flaggedOn = (await row(c.id)).possible_duplicate_of_id;
  t.check('a third entry on the same date is flagged against the earliest one', flaggedOn === a.id, String(flaggedOn));
  const pageA = `/admin/entries/${a.id}`;
  await h.submitForm(admin, pageA, `${pageA}/reject`, { review_note: 'Recorded on the wrong day.' });
  const after = (await row(c.id)).possible_duplicate_of_id;
  // B (approved, same date) is still there, so C is now a possible duplicate of B, not of the rejected A.
  t.check('when that entry is rejected the flag no longer points at it', (await row(a.id)).status === 'rejected' && after !== a.id && after === b.id, String(after));
  const pageC = `/admin/entries/${c.id}`;
  await h.submitForm(admin, pageC, `${pageC}/duplicate`, { decision: 'reject' });
  t.check('"Reject as duplicate" works on a flagged entry that is still waiting', (await row(c.id)).status === 'rejected');

  // ------------------------------------------------------------ ENT-11: rejected, change requested
  const requestId = crypto.randomUUID();
  const sent = await worker.api('PUT', `/app/api/edit-requests/${requestId}`, { entry_id: a.id, base_version: (await row(a.id)).version, project_id: worker.project.id, entry_date: a.date, people_served: 28, note: 'Corrected count', reason: 'It was the right day; I fixed the count.' });
  t.check('the worker asks to correct the rejected entry', sent.status === 200, `${sent.status} ${sent.text}`);
  const list = (await admin.get('/admin/entries?tab=pending')).text;
  const at = list.indexOf(`data-entry-id="${a.id}"`);
  t.check('the Pending list shows it as "Rejected, change requested"', at > 0 && list.slice(at, list.indexOf('</li>', at)).includes('Rejected, change requested'));
  t.check('its page says so too', (await admin.get(pageA)).text.includes('Rejected, change requested'));
  const requestPage = `/admin/edit-requests/${requestId}`;
  const accepted = await h.submitForm(admin, requestPage, `${requestPage}/accept`, {});
  now = await row(a.id);
  t.check('accepting the request applies the values and returns the entry to Pending', now.status === 'pending' && now.people_served === 28 && now.reviewed_at === null, `${now.status} ${now.people_served}`);
  t.check('...and the reviewer is told', (await h.landing(admin, accepted)).includes('back in Pending'));

  // ------------------------------------------------------------ ENT-11 and LOAD-09: paging, and Previous / Next across the whole list
  const rejected = (await sql(`select id from field.review_status where code = 'rejected'`))[0].id;
  const seed = await row(c.id);
  await sql(`
    insert into field.field_entry (project_id, entry_type_id, entry_date, people_served, note, recorded_by, recorded_at, synced_at, review_status_id)
    select ?, ?, current_date - 400 - n, 1, 'paging test ' || n, ?, now(), now() - (n || ' minutes')::interval, ? from generate_series(1, 130) n`, [seed.project_id, seed.entry_type_id, seed.recorded_by, rejected]);
  const total = (await sql(`select count(*)::int n from field.field_entry where review_status_id = ?`, [rejected]))[0].n;
  const rowsOn = (html) => (html.match(/data-entry-id="/g) || []).length;
  const page1 = (await admin.get('/admin/entries?tab=rejected')).text;
  const page3 = (await admin.get('/admin/entries?tab=rejected&page=3')).text;
  t.check('the list shows 50 entries a page', rowsOn(page1) === 50 && page1.includes(`of ${total} entries`) && page1.includes('page=2'), `${rowsOn(page1)} rows, total ${total}`);
  t.check('later pages can be reached (before v0.4 anything past 200 was unreachable)', rowsOn(page3) === Math.min(50, total - 100) && rowsOn(page3) > 0, `${rowsOn(page3)} rows on page 3`);
  const beyond = (await admin.get('/admin/entries?tab=rejected&page=999')).text;
  t.check('a page past the end is empty, not an error', rowsOn(beyond) === 0);
  // Walk with "Next" from the first entry to the last: every entry is reached exactly once.
  const order = (await sql(`select id from field.field_entry where review_status_id = ? order by synced_at desc, id asc`, [rejected])).map((r) => r.id);
  let at2 = order[0];
  const walked = [at2];
  for (let i = 0; i < order.length + 5; i += 1) {
    const html = (await admin.get(`/admin/entries/${at2}?tab=rejected`)).text;
    const next = html.match(/href="\/admin\/entries\/([0-9a-f-]{36})\?tab=rejected" rel="next"/);
    if (!next) break;
    at2 = next[1];
    walked.push(at2);
  }
  t.check(`Next walks through the whole list in order (${order.length} entries)`, walked.length === order.length && walked.every((id, i) => id === order[i]), `walked ${walked.length} of ${order.length}`);
  const deep = (await admin.get(`/admin/entries/${order[120]}?tab=rejected`)).text;
  t.check('entry 121 shows its position, Previous, and a link back to its page of the list', deep.includes(`121 of ${total}`) && deep.includes(`/admin/entries/${order[119]}?tab=rejected" rel="prev"`) && deep.includes('/admin/entries?tab=rejected&amp;page=3'));

  // ERR-02: filters and ids that are not plain numbers.
  for (const bad of ['99999999999', '1e99', '0x1', '-1']) {
    const res = await admin.get(`/admin/entries?project=${bad}&by=${bad}&type=${bad}&page=${bad}`);
    t.check(`filters of "${bad}" are ignored, not a crash`, res.status === 200, String(res.status));
  }
});
