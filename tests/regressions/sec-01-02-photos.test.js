// SEC-01 (Critical): a field worker must not be able to touch a photo they
// do not own. Before v0.4, re-sending any public photo's id with one of the
// worker's own "no consent" people linked that person to the photo, and the
// consent view then hid it from the public site, with no audit trail.
//
// SEC-02 (High): a photo that arrives after its entry was approved is not
// public until a reviewer accepts it.
//
// SEC-06: the emailed sign-in code is not stored anywhere readable.

const crypto = require('node:crypto');
const sharp = require('sharp');

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, base }) => {
  const jpeg = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#7799aa' } }).jpeg().toBuffer();
  const worker = client();
  await signIn(worker, 'field2.demo@example.org', { next: '/app/' });
  const api = (method, path, body, type = 'application/json') =>
    worker.send(method, path, { headers: { 'x-requested-with': 'srca-app', 'content-type': type }, body: body && type === 'application/json' ? JSON.stringify(body) : body });
  const publicStatus = async (id) => (await fetch(`${base}/media/${id}/400`)).status;
  const today = new Date().toISOString().slice(0, 10);

  const boot = JSON.parse((await api('GET', '/app/api/bootstrap')).text);
  const project = boot.projects.find((p) => p.type === 'project');

  // --- the worker's own new entry, with one person who has NOT given consent
  const entryId = crypto.randomUUID();
  const personId = crypto.randomUUID();
  const made = await api('PUT', `/app/api/entries/${entryId}`, {
    project_id: project.id, entry_type: 'visit', entry_date: today, note: 'photo rules test', recorded_at: new Date().toISOString(), expected_photos: 1,
    people: [{ id: personId, name: 'No Consent Person' }],
  });
  t.check('the worker can record an entry', made.status === 200, `${made.status} ${made.text.slice(0, 80)}`);

  // --- SEC-01: other people's photos
  const victims = await sql(`
    (select p.id, 'another entry''s photo' as kind from report.v_publishable_photo p where p.entry_id is not null limit 1)
    union all
    (select p.id, 'a staff upload' as kind from report.v_publishable_photo p where p.entry_id is null limit 1)`);
  t.check('there are public photos to try it on', victims.length >= 1, `${victims.length} found`);
  for (const victim of victims) {
    const before = await publicStatus(victim.id);
    const linksBefore = (await sql('select count(*)::int n from field.photo_person where photo_id = ?', [victim.id]))[0].n;
    const attack = await api('PUT', `/app/api/photos/${victim.id}?entry=${entryId}&people=${personId}`, jpeg, 'image/jpeg');
    const linksAfter = (await sql('select count(*)::int n from field.photo_person where photo_id = ?', [victim.id]))[0].n;
    t.check(`${victim.kind}: re-sending its id is refused`, attack.status === 403, `${attack.status} ${attack.text}`);
    t.check(`${victim.kind}: no person was linked to it`, linksAfter === linksBefore, `${linksBefore} -> ${linksAfter}`);
    t.check(`${victim.kind}: it is still public`, before === 200 && (await publicStatus(victim.id)) === 200, `${before} -> ${await publicStatus(victim.id)}`);
  }

  // --- the worker's own photo still works, and is audited
  const ownPhoto = crypto.randomUUID();
  const own = await api('PUT', `/app/api/photos/${ownPhoto}?entry=${entryId}&people=${personId}`, jpeg, 'image/jpeg');
  const ownLinks = (await sql('select count(*)::int n from field.photo_person where photo_id = ?', [ownPhoto]))[0].n;
  t.check('uploading a photo to their own entry works, with their own person linked', own.status === 200 && ownLinks === 1, `${own.status}, ${ownLinks} link`);
  const again = await api('PUT', `/app/api/photos/${ownPhoto}?entry=${entryId}&people=${personId}`, jpeg, 'image/jpeg');
  t.check('sending the same photo again is harmless', again.status === 200 && (await sql('select count(*)::int n from core.photo where id = ?', [ownPhoto]))[0].n === 1);
  const audits = await sql(`select summary from core.audit_log where table_name = 'photo' and record_id = ?`, [ownPhoto]);
  t.check('the upload is in the audit log', audits.length === 1 && /field app/.test(audits[0].summary), JSON.stringify(audits));

  // A person from someone else's entry cannot be linked.
  const stranger = (await sql('select pe.id from field.entry_person pe where pe.entry_id <> ? limit 1', [entryId]))[0];
  const other = crypto.randomUUID();
  await api('PUT', `/app/api/photos/${other}?entry=${entryId}&people=${stranger.id}`, jpeg, 'image/jpeg');
  t.check("a person from another entry is not linked", (await sql('select count(*)::int n from field.photo_person where photo_id = ?', [other]))[0].n === 0);

  // The cap: 10 photos per entry (2 exist already).
  const statuses = [];
  for (let i = 0; i < 10; i += 1) statuses.push((await api('PUT', `/app/api/photos/${crypto.randomUUID()}?entry=${entryId}`, jpeg, 'image/jpeg')).status);
  const stored = (await sql('select count(*)::int n from core.photo where entry_id = ?', [entryId]))[0].n;
  t.check('an entry holds at most 10 photos', stored === 10 && statuses.filter((s) => s === 422).length === 2, `${stored} stored; answers ${statuses.join(',')}`);

  // Not photos: SVG, a cut-off JPEG, text. Each is a 422 (the phone flags it), never a 500.
  const big = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#335577' } }).jpeg().toBuffer();
  const bad = {
    'an SVG': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'),
    'a cut-off JPEG': big.subarray(0, Math.floor(big.length * 0.3)),
    'plain text': Buffer.from('this is not a photo'),
  };
  const entry2 = crypto.randomUUID();
  await api('PUT', `/app/api/entries/${entry2}`, { project_id: project.id, entry_type: 'visit', entry_date: today, note: 'photo rules test 2', recorded_at: new Date().toISOString(), expected_photos: 0 });
  for (const [what, body] of Object.entries(bad)) {
    const res = await api('PUT', `/app/api/photos/${crypto.randomUUID()}?entry=${entry2}`, body, 'image/jpeg');
    t.check(`${what} is refused as "not an image"`, res.status === 422 && res.text.includes('not_an_image'), `${res.status} ${res.text}`);
  }
  t.check('none of those left a photo row', (await sql('select count(*)::int n from core.photo where entry_id = ?', [entry2]))[0].n === 0);

  // --- SEC-02: a photo added after approval
  const approved = (await sql(`
    select e.id from field.field_entry e join field.review_status rs on rs.id = e.review_status_id
    join core.staff_user u on u.id = e.recorded_by
    where rs.code = 'approved' and u.email = 'field2.demo@example.org' limit 1`))[0];
  const latePhoto = crypto.randomUUID();
  const late = await api('PUT', `/app/api/photos/${latePhoto}?entry=${approved.id}`, jpeg, 'image/jpeg');
  const row = (await sql('select needs_review, is_hidden from core.photo where id = ?', [latePhoto]))[0];
  t.check('a photo sent after approval is stored and marked for review', late.status === 200 && row && row.needs_review === true, `${late.status} ${JSON.stringify(row)}`);
  t.check('...and is NOT public', (await publicStatus(latePhoto)) === 404, String(await publicStatus(latePhoto)));
  t.check('...and the entry is still approved', (await sql(`select rs.code from field.field_entry e join field.review_status rs on rs.id = e.review_status_id where e.id = ?`, [approved.id]))[0].code === 'approved');
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  t.check('...but staff can see it, to review it', (await admin.get(`/media/${latePhoto}/400`)).status === 200);
  // What a reviewer's "accept" does (the screen for it is tested with the review screens).
  await sql('update core.photo set needs_review = false, reviewed_at = now() where id = ?', [latePhoto]);
  t.check('once accepted it is public', (await publicStatus(latePhoto)) === 200);

  // People cannot be added to an already public photo of an approved entry.
  const publicOwn = (await sql(`select p.id from report.v_publishable_photo p where p.entry_id = ? and p.id <> ? limit 1`, [approved.id, latePhoto]))[0];
  const someone = (await sql('select id from field.entry_person where entry_id = ? limit 1', [approved.id]))[0];
  if (publicOwn && someone) {
    const before = (await sql('select count(*)::int n from field.photo_person where photo_id = ?', [publicOwn.id]))[0].n;
    await api('PUT', `/app/api/photos/${publicOwn.id}?entry=${approved.id}&people=${someone.id}`, jpeg, 'image/jpeg');
    t.check('people cannot be added to a reviewed photo from the phone', (await sql('select count(*)::int n from field.photo_person where photo_id = ?', [publicOwn.id]))[0].n === before);
  } else {
    console.log('SKIP  sec-01-02-photos: no approved entry of this worker has both a public photo and a person');
  }

  // Unknown sizes are "not found" (they used to be served as the 800 px image, and a control character crashed).
  const anyPublic = victims[0].id;
  for (const size of ['801', 'original', '800.jpg', '%00', '0']) {
    const res = await fetch(`${base}/media/${anyPublic}/${size}`);
    t.check(`/media/<id>/${size} is not found`, res.status === 404, String(res.status));
  }

  // --- SEC-06: the sign-in code is not readable in the email log
  const viewer = client();
  await viewer.post('/sign-in', { email: 'viewer.demo@example.org', password: 'SrcaDemo-2026', _csrf: await viewer.token('/sign-in') });
  const mail = (await sql(`select subject from crm.email_message where to_email = 'viewer.demo@example.org' and email_type = 'mfa_code' order by id desc limit 1`))[0];
  t.check('the sign-in code is not in the stored email subject', mail && !/[0-9]{6}/.test(mail.subject), mail && mail.subject);
});
