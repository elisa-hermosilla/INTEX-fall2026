// Consent: what "no people" means, withdrawing, and recording consent again.
//
// ENT-04. Before v0.4:
//   - a photo with nobody linked to it was treated as "No identifiable
//     people" and went public on approval, even when its entry had people
//     recorded WITHOUT consent;
//   - a story whose entry had no people at all showed a green "Consent
//     given" and could be published although it named people;
//   - a consent time in 2099 counted as consent.
// ENT-05. Before v0.4 the entry page withdrew consent with one click, and
// nothing could put consent back.
// SEC-01 (recovery tool): an admin can take a wrongly linked person off a photo.
//
// The photo rule changed report.v_publishable_photo, so this test first
// proves, on the untouched demo data, that the change made no public photo
// disappear and let no photo lacking consent appear.

const t = require('./lib')(__filename);

// "This person lacks consent", exactly as before v0.4 (no future-time check).
const LACKS_BEFORE = '(pe.consent_given_at is null or pe.withdrawn_at is not null or (pe.is_child and pe.guardian_name is null))';
// The view as it was before this version (migration 20261204000150), written out for comparison.
const OLD_RULE = `
  select ph.id from core.photo ph
  left join field.field_entry e on e.id = ph.entry_id
  left join field.review_status rs on rs.id = e.review_status_id
  where ph.upload_status = 'uploaded' and not ph.is_hidden and not ph.needs_review
    and (ph.entry_id is null or rs.code = 'approved')
    and not exists (select 1 from field.photo_person pp join field.entry_person pe on pe.id = pp.person_id where pp.photo_id = ph.id and ${LACKS_BEFORE})`;

t.run(async (tools) => {
  const { sql, base } = tools;
  const h = require('./entries-helpers')(tools);

  // ------------------------------------------------------------ the demo data, before anything is touched
  const [oldIds, newIds] = await Promise.all([sql(OLD_RULE), sql('select id from report.v_publishable_photo')]);
  const before = new Set(oldIds.map((r) => r.id));
  const now = new Set(newIds.map((r) => r.id));
  const gone = [...before].filter((id) => !now.has(id));
  const appeared = [...now].filter((id) => !before.has(id));
  t.check(`demo data: every photo that was public is still public (${before.size} photos)`, before.size > 0 && gone.length === 0, `${gone.length} disappeared`);
  t.check('demo data: no photo became public through the new rule', appeared.length === 0, `${appeared.length} appeared`);
  // Independent of the view: no public photo shows, or may show, someone who lacks consent.
  const lacking = await sql(`
    select v.id from report.v_publishable_photo v join core.photo ph on ph.id = v.id
    where exists (select 1 from field.photo_person pp join field.entry_person pe on pe.id = pp.person_id where pp.photo_id = v.id and (${LACKS_BEFORE} or pe.consent_given_at > now()))
       or (ph.entry_id is not null and not ph.no_people
           and not exists (select 1 from field.photo_person pp where pp.photo_id = v.id)
           and exists (select 1 from field.entry_person pe where pe.entry_id = ph.entry_id and (${LACKS_BEFORE} or pe.consent_given_at > now())))`);
  t.check('demo data: no public photo lacks consent', lacking.length === 0, `${lacking.length} found`);

  const worker = await h.phone('field.demo@example.org');
  const admin = await h.staff('admin.demo@example.org');
  const editor = await h.staff('editor.demo@example.org');

  // ------------------------------------------------------------ ENT-04: the photo rule on a fresh entry
  const entry = await worker.entry({ people: [{ name: 'Agnes Consent', consent: true }, { name: 'Ben Noconsent', consent: false }], note: 'Consent rule test', expectedPhotos: 3 });
  const [agnes, ben] = entry.people;
  const withAgnes = await worker.photo(entry.id, { people: [agnes.id], color: '#336699' });
  const noPeople = await worker.photo(entry.id, { none: true, color: '#669933' });
  const unmarked = await worker.photo(entry.id, { color: '#993366' }); // nobody marked, and "No identifiable people" not chosen
  t.check('an entry with one consenting and one non-consenting person, and three photos, is recorded', entry.status === 200 && [withAgnes, noPeople, unmarked].every((p) => p.status === 200), `${entry.status} ${entry.answer}`);
  t.check('the worker\'s choice "No identifiable people" is stored on that photo only', (await sql('select id from core.photo where entry_id = ? and no_people', [entry.id])).map((r) => r.id).join() === noPeople.id);

  const page = `/admin/entries/${entry.id}`;
  let shown = (await admin.get(page)).text;
  t.check('the entry page shows "No identifiable people" only for the photo where the worker chose it', (shown.match(/No identifiable people \(chosen by the worker\)/g) || []).length === 1);
  t.check('...and says the unmarked photo counts as showing everyone on the entry', shown.includes('Nobody was marked in this photo') && /Ben Noconsent\s+has no consent/.test(shown));
  t.check('...and that 1 photo will not be published', /1 photo\s+will not be published/.test(shown));
  await h.approve(admin, entry.id);
  t.check('after approval: the photo of the consenting person is public', (await h.photoStatus(withAgnes.id)) === 200);
  t.check('after approval: the "No identifiable people" photo is public', (await h.photoStatus(noPeople.id)) === 200);
  t.check('after approval: the unmarked photo is NOT public, because someone on the entry has no consent', (await h.photoStatus(unmarked.id)) === 404, String(await h.photoStatus(unmarked.id)));
  const consentList = (await admin.get(`/admin/stories/consent/photos/${unmarked.id}`)).text;
  t.check('Photos & Consent explains why', consentList.includes('Not public') && consentList.includes('Nobody was marked in this photo') && consentList.includes('Ben Noconsent'));

  // An entry where everyone consented: an unmarked photo is fine.
  const allGood = await worker.entry({ people: [{ name: 'Clara Consent', consent: true }], note: 'All consented' });
  const unmarkedOk = await worker.photo(allGood.id, {});
  await h.approve(admin, allGood.id);
  t.check('an unmarked photo on an entry where everyone consented is public', (await h.photoStatus(unmarkedOk.id)) === 200);

  // A consent time in the future does not count.
  const future = await worker.entry({ people: [{ name: 'Fay Future', consent: '2099-01-01T00:00:00.000Z' }], note: 'Future consent' });
  if (future.status === 200) {
    const futurePhoto = await worker.photo(future.id, { people: [future.people[0].id] });
    await h.approve(admin, future.id);
    t.check('a consent time in 2099 does not make a photo public', (await h.photoStatus(futurePhoto.id)) === 404);
    t.check('...and the entry page says the consent time is in the future', (await admin.get(`/admin/entries/${future.id}`)).text.includes('Consent time is in the future'));
  } else {
    t.check('a consent time in 2099 is refused when the entry is uploaded', future.status === 422, `${future.status} ${future.answer}`);
  }

  // ------------------------------------------------------------ ENT-05: no one-click withdrawal on the entry page
  shown = (await admin.get(page)).text;
  t.check('the entry page has no Withdraw consent form', !shown.includes('/withdraw"') && !/Withdraw consent<\/button>/.test(shown));
  const oldRoute = await admin.post(`/admin/people/${agnes.id}/withdraw`, { _csrf: await admin.token(page), reason: 'one click' });
  t.check('the old one-click address is gone', oldRoute.status === 404 && (await sql('select withdrawn_at from field.entry_person where id = ?', [agnes.id]))[0].withdrawn_at === null, String(oldRoute.status));

  // ------------------------------------------------------------ ENT-05: record consent (again), and withdraw through the confirm page
  const benPage = `/admin/stories/people/${ben.id}/consent`;
  const noNote = await h.submitForm(admin, benPage, benPage, { note: '   ' });
  t.check('recording consent without a note is refused', noNote.status === 400 && (await sql('select consent_given_at from field.entry_person where id = ?', [ben.id]))[0].consent_given_at === null, String(noNote.status));
  const viewer = await h.staff('viewer.demo@example.org');
  const viewerTry = await viewer.post(benPage, { _csrf: await viewer.token('/admin/entries'), note: 'I am only a viewer' });
  t.check('a viewer cannot record consent', viewerTry.status === 403, String(viewerTry.status));
  const recorded = await h.submitForm(editor, benPage, benPage, { note: 'Ben signed the paper form on a follow-up visit.' });
  t.check('an editor records consent with a note', recorded.status >= 300 && recorded.status < 400 && (await sql('select consent_given_at from field.entry_person where id = ?', [ben.id]))[0].consent_given_at !== null, String(recorded.status));
  t.check('the unmarked photo becomes public once everyone on the entry has consent', (await h.photoStatus(unmarked.id)) === 200);

  // Withdraw: the confirmation page comes first (a GET changes nothing), then the POST.
  const withdrawPage = `/admin/stories/people/${agnes.id}/withdraw`;
  const confirm = await admin.get(withdrawPage);
  t.check('opening the withdrawal page withdraws nothing', confirm.status === 200 && confirm.text.includes('What happens when you withdraw consent') && (await h.photoStatus(withAgnes.id)) === 200);
  await h.submitForm(admin, withdrawPage, withdrawPage, { reason: 'Asked in person.' });
  t.check('after confirming, her photo leaves the public site at once', (await h.photoStatus(withAgnes.id)) === 404);
  t.check('...and so does the unmarked photo of the same entry (it may show her)', (await h.photoStatus(unmarked.id)) === 404);
  t.check('...while the "No identifiable people" photo stays', (await h.photoStatus(noPeople.id)) === 200);

  const agnesPage = `/admin/stories/people/${agnes.id}/consent`;
  const photoPage = (await admin.get(`/admin/stories/consent/photos/${withAgnes.id}`)).text;
  t.check('Photos & Consent offers "Record consent again" for her', photoPage.includes(agnesPage) && photoPage.includes('Record Consent Again'));
  await h.submitForm(admin, agnesPage, agnesPage, { note: 'Withdrawn by mistake: it was meant for another person.' });
  const agnesRow = (await sql('select consent_given_at, withdrawn_at, withdrawn_by from field.entry_person where id = ?', [agnes.id]))[0];
  t.check('recording consent again sets a new consent time and clears the withdrawal', agnesRow.withdrawn_at === null && agnesRow.withdrawn_by === null && Date.now() - new Date(agnesRow.consent_given_at).getTime() < 60000, JSON.stringify(agnesRow));
  t.check('her photo is back on the public site', (await h.photoStatus(withAgnes.id)) === 200 && (await h.photoStatus(unmarked.id)) === 200);
  const history = await sql(`select action, summary, changes from core.audit_log where table_name = 'entry_person' and record_id = ? order by id`, [agnes.id]);
  t.check('the audit log holds the withdrawal, and the new consent with its note', history.length === 2 && history[0].action === 'withdraw_consent' && history[1].action === 'record_consent' && history[1].summary.includes('Withdrawn by mistake') && Boolean(history[1].changes.withdrawn_at), JSON.stringify(history.map((r) => r.summary)));

  // ------------------------------------------------------------ ENT-04 and ENT-05: stories
  // A story with one person: withdrawn consent hides it, recorded again restores it.
  const storyEntry = await worker.entry({ type: 'story', people: [{ name: 'Dora Story', consent: true }], note: 'Dora told us how the tank changed her mornings.' });
  await h.approve(admin, storyEntry.id);
  const newStory = `/admin/stories/new?entry=${storyEntry.id}`;
  const created = await h.submitForm(admin, newStory, `/admin/stories?entry=${storyEntry.id}`, { f_title: 'A tank for Dora', f_slug: '', f_body: 'Dora told us how the tank changed her mornings.' });
  const storyPage = created.location;
  const storyId = Number(String(storyPage).split('/').pop());
  t.check('a story is created from the approved entry', /^\/admin\/stories\/\d+$/.test(String(storyPage)), `${created.status} ${storyPage}`);
  const isPublic = async (id) => (await sql('select count(*)::int n from report.v_public_story where id = ?', [id]))[0].n === 1;
  const publicPage = async (id) => (await fetch(`${base}/stories/${id}`)).status;
  // Publish with the page's own form: its hidden fields (token, version) plus the story fields, sent to /publish.
  const publishForm = async (who, id, fields) => who.post(`/admin/stories/${id}/publish`, { ...(await h.formFields(who, `/admin/stories/${id}`, `/admin/stories/${id}/draft`)), ...fields });
  const published = await publishForm(admin, storyId, { f_title: 'A tank for Dora', f_slug: '', f_body: 'Dora told us how the tank changed her mornings.' });
  t.check('a story whose one person consented is published and public', published.status >= 300 && published.status < 400 && (await isPublic(storyId)) && (await publicPage(storyId)) === 200, `${published.status}, public ${await isPublic(storyId)}, page ${await publicPage(storyId)}`);
  const doraWithdraw = `/admin/stories/people/${storyEntry.people[0].id}/withdraw`;
  await h.submitForm(admin, doraWithdraw, doraWithdraw, {});
  t.check('withdrawing her consent hides the story at once', !(await isPublic(storyId)) && (await publicPage(storyId)) === 404);
  const hiddenPage = (await admin.get(storyPage)).text;
  t.check('the story page says exactly why it is hidden', hiddenPage.includes('published but hidden from the public site') && hiddenPage.includes('Dora Story: consent withdrawn.'));
  // A hidden story cannot be featured (ENT-11).
  const feature = await publishForm(admin, storyId, { f_title: 'A tank for Dora', f_slug: '', f_body: 'Dora told us how the tank changed her mornings.', f_is_featured: '1' });
  t.check('a story that is not public because of consent cannot be featured', feature.status === 400 && feature.text.includes('cannot be featured') && (await sql('select is_featured from cms.story where id = ?', [storyId]))[0].is_featured === false, String(feature.status));
  const doraConsent = `/admin/stories/people/${storyEntry.people[0].id}/consent`;
  await h.submitForm(admin, doraConsent, doraConsent, { note: 'Dora asked for the story to be shown again.' });
  t.check('recording consent again restores the story', (await isPublic(storyId)) && (await publicPage(storyId)) === 200);

  // A story whose entry has NO people recorded, although its text names two.
  const bare = await worker.entry({ type: 'story', people: [], note: 'Mary and her son John collected water for two hours every day.' });
  await h.approve(admin, bare.id);
  const bareNew = `/admin/stories/new?entry=${bare.id}`;
  const bareCreated = await h.submitForm(admin, bareNew, `/admin/stories?entry=${bare.id}`, { f_title: 'Two hours for water', f_slug: '', f_body: 'A family collected water for two hours every day.' });
  const bareId = Number(String(bareCreated.location).split('/').pop());
  const barePage = (await admin.get(`/admin/stories/${bareId}`)).text;
  t.check('with no people recorded the story page says "No people recorded", not "Consent given"', barePage.includes('<strong>No people recorded</strong>') && !barePage.includes('<strong>Consent given</strong>'));
  t.check('the entry page says "No people recorded" too', (await admin.get(`/admin/entries/${bare.id}`)).text.includes('No people recorded'));
  const fields = { f_title: 'Two hours for water', f_slug: '', f_body: 'A family collected water for two hours every day.' };
  const unchecked = await publishForm(admin, bareId, fields);
  t.check('publishing it without the confirmation is refused', unchecked.status === 400 && unchecked.text.includes('No identifiable person is named or shown in this story') && (await sql('select published_at from cms.story where id = ?', [bareId]))[0].published_at === null, String(unchecked.status));
  const oneClick = await h.submitForm(admin, '/admin/stories?tab=unapproved', `/admin/stories/${bareId}/publish-now`, {});
  t.check('the one-click Publish in the list is refused for it too', (await sql('select published_at from cms.story where id = ?', [bareId]))[0].published_at === null && String(oneClick.location).includes(`/admin/stories/${bareId}`), `${oneClick.status} ${oneClick.location}`);
  const checked = await publishForm(admin, bareId, { ...fields, confirm_no_people: 'yes' });
  t.check('with the box checked it is published', checked.status >= 300 && checked.status < 400 && (await isPublic(bareId)), String(checked.status));
  const confirmed = await sql(`select summary from core.audit_log where table_name = 'story' and record_id = ? and action = 'confirm_no_people'`, [String(bareId)]);
  t.check('the confirmation is in the audit log', confirmed.length === 1 && /no identifiable person is named or shown/.test(confirmed[0].summary), JSON.stringify(confirmed));

  // ------------------------------------------------------------ SEC-01: the recovery tool
  // What the old attack left behind: a non-consenting person linked to someone else's public photo.
  const victim = noPeople.id;
  const outsider = await worker.entry({ people: [{ name: 'Wrong Link', consent: false }], note: 'Recovery tool test' });
  await sql('insert into field.photo_person (photo_id, person_id) values (?, ?)', [victim, outsider.people[0].id]);
  t.check('a wrong link to a person without consent hides a public photo', (await h.photoStatus(victim)) === 404);
  const removePage = `/admin/stories/consent/photos/${victim}/people/${outsider.people[0].id}/remove`;
  const victimPage = (await admin.get(`/admin/stories/consent/photos/${victim}`)).text;
  t.check('Photos & Consent offers an admin "Remove from this photo"', victimPage.includes(removePage));
  t.check('...but not an editor', !(await editor.get(`/admin/stories/consent/photos/${victim}`)).text.includes('Remove from This Photo'));
  const editorTry = await editor.post(removePage, { _csrf: await editor.token('/admin/entries'), reason: 'I am an editor' });
  t.check('an editor cannot remove a person from a photo', editorTry.status === 403 && (await h.photoStatus(victim)) === 404, String(editorTry.status));
  const noReason = await h.submitForm(admin, removePage, removePage, { reason: '' });
  t.check('an admin must give a reason', noReason.status === 400 && (await h.photoStatus(victim)) === 404, String(noReason.status));
  const removed = await h.submitForm(admin, removePage, removePage, { reason: 'Linked by mistake: this person is not in the picture.' });
  t.check('with a reason, the person is removed and the photo is public again', removed.status >= 300 && removed.status < 400 && (await h.photoStatus(victim)) === 200 && (await sql('select count(*)::int n from field.photo_person where photo_id = ? and person_id = ?', [victim, outsider.people[0].id]))[0].n === 0);
  t.check('the person and their consent record are untouched', (await sql('select consent_given_at from field.entry_person where id = ?', [outsider.people[0].id])).length === 1);
  const removal = await sql(`select summary, changes from core.audit_log where action = 'remove_person_from_photo' and record_id = ?`, [victim]);
  t.check('the removal and its reason are in the audit log', removal.length === 1 && removal[0].summary.includes('Wrong Link') && removal[0].summary.includes('Linked by mistake'), JSON.stringify(removal));
});
