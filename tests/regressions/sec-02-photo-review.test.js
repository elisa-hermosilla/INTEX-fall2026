// SEC-02 (High), the reviewer's side: a photo that arrives after its entry
// was approved waits for a reviewer.
//
// The server side (tests/regressions/sec-01-02-photos.test.js) marks such a
// photo "needs review" and keeps it off the public site. This test covers
// what the reviewer sees and does:
//   - the entry shows in the Pending tab with a "New photos" badge, and the
//     Pending count, the sidebar badge and the dashboard card include it;
//   - the entry's own status stays Approved;
//   - Accept makes the photo public; Hide keeps it private; both are in the
//     audit log; either one takes the entry out of the Pending tab again.

const t = require('./lib')(__filename);

t.run(async (tools) => {
  const { sql } = tools;
  const h = require('./entries-helpers')(tools);
  const worker = await h.phone('field.demo@example.org');
  const admin = await h.staff('admin.demo@example.org');
  const entriesService = require('../../src/services/entries');

  // What the three places that count "waiting for review" say.
  const counts = async () => {
    const list = (await admin.get('/admin/entries?tab=pending')).text;
    const dash = (await admin.get('/admin')).text;
    const tab = Number((list.match(/aria-current="page">Pending <span class="tab-count">(\d+)<\/span>/) || [])[1]);
    // The sidebar badge is the number inside the Field Entries menu item; the dashboard card is the figure under its title.
    const menu = dash.slice(dash.indexOf('href="/admin/entries"'));
    const sidebar = Number((menu.slice(0, menu.indexOf('</a>')).match(/class="badge">(\d+)</) || [])[1]);
    const card = Number((dash.slice(dash.indexOf('Field entries waiting for review')).match(/class="figure[^"]*">([\d,]+)</) || [])[1]);
    return { tab, sidebar, card, service: await entriesService.countWaitingForReview(), list, dash };
  };

  const entry = await worker.entry({ note: 'Late photo review test', expectedPhotos: 1 });
  const first = await worker.photo(entry.id, { none: true });
  t.check('the worker records an entry with one photo', entry.status === 200 && first.status === 200, `${entry.status} ${first.status}`);
  await h.approve(admin, entry.id);
  t.check('a reviewer approves it, and its photo is public', (await h.entryStatus(entry.id)) === 'approved' && (await h.photoStatus(first.id)) === 200);

  const before = await counts();
  t.check('before: the approved entry is not in the Pending tab', !before.list.includes(`data-entry-id="${entry.id}"`) && before.tab === before.service, `tab ${before.tab}, service ${before.service}`);

  // --- two photos arrive after approval
  const lateA = await worker.photo(entry.id, { none: true, color: '#aa7755' });
  const lateB = await worker.photo(entry.id, { none: true, color: '#55aa77' });
  t.check('two photos sent after approval are stored but not public', lateA.status === 200 && lateB.status === 200 && (await h.photoStatus(lateA.id)) === 404 && (await h.photoStatus(lateB.id)) === 404);

  const waiting = await counts();
  const row = waiting.list.slice(waiting.list.indexOf(`data-entry-id="${entry.id}"`));
  t.check('the entry is now in the Pending tab with a "New photos" badge', waiting.list.includes(`data-entry-id="${entry.id}"`) && row.slice(0, row.indexOf('</li>')).includes('New photos'));
  t.check('the Pending count went up by one', waiting.tab === before.tab + 1 && waiting.service === before.service + 1, `tab ${before.tab} -> ${waiting.tab}, service ${before.service} -> ${waiting.service}`);
  t.check('the sidebar badge and the dashboard card show the same number', waiting.sidebar === waiting.tab && waiting.card === waiting.tab, `tab ${waiting.tab}, sidebar ${waiting.sidebar}, dashboard card ${waiting.card}`);
  t.check("the entry's own status is still Approved", (await h.entryStatus(entry.id)) === 'approved');

  const page = `/admin/entries/${entry.id}`;
  const shown = (await admin.get(page)).text;
  t.check('the entry page marks the new photos and offers Accept and Hide', shown.includes('New: needs review') && shown.includes(`/admin/photos/${lateA.id}/accept`) && shown.includes(`/admin/photos/${lateB.id}/hidden`) && shown.includes('arrived after this entry was approved'));
  // The public first photo is untouched.
  t.check('the photo that was already public stays public', (await h.photoStatus(first.id)) === 200);

  // --- accept one
  const accepted = await h.submitForm(admin, page, `/admin/photos/${lateA.id}/accept`);
  const rowA = (await sql('select needs_review, reviewed_at is not null as reviewed, reviewed_by, is_hidden from core.photo where id = ?', [lateA.id]))[0];
  const adminId = (await sql(`select id from core.staff_user where email = 'admin.demo@example.org'`))[0].id;
  t.check('Accept clears "needs review" and records who and when', accepted.status >= 300 && accepted.status < 400 && rowA.needs_review === false && rowA.reviewed && rowA.reviewed_by === adminId, JSON.stringify(rowA));
  t.check('the accepted photo is public', (await h.photoStatus(lateA.id)) === 200);
  t.check('the other new photo is still not public, and the entry still waits', (await h.photoStatus(lateB.id)) === 404 && (await counts()).tab === before.tab + 1);

  // --- hide the other
  await h.submitForm(admin, page, `/admin/photos/${lateB.id}/hidden`);
  const rowB = (await sql('select needs_review, is_hidden from core.photo where id = ?', [lateB.id]))[0];
  t.check('Hide keeps the photo private', rowB.is_hidden === true && (await h.photoStatus(lateB.id)) === 404, JSON.stringify(rowB));

  const done = await counts();
  t.check('with both photos decided the entry leaves the Pending tab, and the count is back', !done.list.includes(`data-entry-id="${entry.id}"`) && done.tab === before.tab && done.service === before.service, `tab ${done.tab}, service ${done.service}`);
  t.check('the entry is still Approved', (await h.entryStatus(entry.id)) === 'approved');

  const audits = await sql(`select action, record_id, summary from core.audit_log where table_name = 'photo' and record_id in (?, ?) and action in ('accept_photo', 'update') order by id`, [lateA.id, lateB.id]);
  t.check('accepting and hiding are both in the audit log', audits.some((a) => a.action === 'accept_photo' && a.record_id === lateA.id) && audits.some((a) => a.record_id === lateB.id && /Hid a photo/.test(a.summary)), JSON.stringify(audits));

  // A hidden late photo that is shown again still needs accepting: it does not slip out unreviewed.
  await h.submitForm(admin, page, `/admin/photos/${lateB.id}/hidden`);
  t.check('un-hiding a photo that was never accepted does not make it public', (await h.photoStatus(lateB.id)) === 404 && (await counts()).tab === before.tab + 1);

  // A viewer (no review permission) can do neither.
  const viewer = await h.staff('viewer.demo@example.org');
  const token = await viewer.token('/admin/entries');
  const refused = await viewer.post(`/admin/photos/${lateB.id}/accept`, { _csrf: token });
  t.check('someone without the review permission cannot accept a photo', refused.status === 403 && (await sql('select needs_review from core.photo where id = ?', [lateB.id]))[0].needs_review === true, String(refused.status));
});
