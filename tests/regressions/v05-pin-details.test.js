// v0.5: the Impact map pin pop-up loads one place's details from
// /impact/pin/:id. The route must send ONLY what is public:
//   - a public project returns its data;
//   - a photo without consent, one withdrawn, and one still awaiting review
//     are not in the response;
//   - an unpublished story and a story dated in the future are not in it;
//   - an id that is not plain digits, an unknown id and an inactive place are
//     a 404 (a small JSON answer), never a 500.

const t = require('./lib')(__filename);

t.run(async ({ client, sql }) => {
  const web = client();
  const worker = (await sql(`select id from core.staff_user where email = 'field.demo@example.org'`))[0].id;

  const [project] = await sql(`insert into core.project (name, project_type_id, pillar_id, description, village, province_id, latitude, longitude, start_date, slug)
    select 'Pin test project', (select id from core.project_type where code = 'project'), (select id from core.pillar order by id limit 1), 'A **bold** place for the pin test.', 'Pinville',
           (select id from core.province order by id limit 1), -9.4, 160.1, date '2021-01-01', 'pin-test-project' returning id`);

  const entry = async (note) => (await sql(`insert into field.field_entry (project_id, entry_type_id, entry_date, people_served, note, recorded_by, recorded_at, synced_at, review_status_id, reviewed_by, reviewed_at)
    values (?, (select id from field.entry_type where code = 'visit'), current_date, 12, ?, ?, now(), now(), (select id from field.review_status where code = 'approved'), ?, now()) returning id`, [project.id, note, worker, worker]))[0].id;
  const photo = async (entryId, alt, { needsReview = false } = {}) => (await sql(`insert into core.photo (entry_id, source, file_key, mime_type, size_bytes, width, height, alt_text, upload_status, uploaded_by, uploaded_at, needs_review)
    values (?, 'field', 'photos/pin/' || gen_random_uuid() || '.jpg', 'image/jpeg', 1000, 800, 600, ?, 'uploaded', ?, now(), ?) returning id`, [entryId, alt, worker, needsReview]))[0].id;

  // Entry A: nobody recorded in it, so its photos and stories are public.
  const entryA = await entry('pin test A');
  const goodPhoto = await photo(entryA, 'Pin test good photo');
  const reviewPhoto = await photo(entryA, 'Pin test awaiting review', { needsReview: true });
  // Entry B: its people have not consented (one never did, one withdrew); photos of them are not public.
  const entryB = await entry('pin test B');
  const noConsentPhoto = await photo(entryB, 'Pin test no consent');
  const withdrawnPhoto = await photo(entryB, 'Pin test withdrawn');
  const [never] = await sql(`insert into field.entry_person (entry_id, full_name, consent_given_at) values (?, 'Pin Test Never', null) returning id`, [entryB]);
  const [withdrew] = await sql(`insert into field.entry_person (entry_id, full_name, consent_given_at, withdrawn_at) values (?, 'Pin Test Withdrew', now() - interval '3 days', now()) returning id`, [entryB]);
  await sql('insert into field.photo_person (photo_id, person_id) values (?, ?), (?, ?)', [noConsentPhoto, never.id, withdrawnPhoto, withdrew.id]);

  const story = (title, slug, publishedAt) => sql(`insert into cms.story (title, slug, body, source_entry_id, published_at, created_by) values (?, ?, 'Story body for the pin test.', ?, ${publishedAt}, ?)`, [title, slug, entryA, worker]);
  await story('Pin public story', 'pin-public-story', "now() - interval '2 days'");
  await story('Pin future story', 'pin-future-story', "now() + interval '5 days'");
  await story('Pin unpublished story', 'pin-unpublished-story', 'null');

  const get = async (id) => {
    const res = await web.get(`/impact/pin/${id}`);
    let body = null;
    try { body = JSON.parse(res.text); } catch (e) { /* not JSON */ }
    return { ...res, body };
  };

  // --- a public project returns its data
  const ok = await get(project.id);
  t.check('a public project answers 200 as JSON', ok.status === 200 && /json/.test(ok.headers.get('content-type')) && ok.body, `${ok.status} ${ok.text.slice(0, 80)}`);
  t.check('...with its name, kind, place and description', ok.body.name === 'Pin test project' && ok.body.business === false && ok.body.kind === 'Project' && ok.body.place.startsWith('Pinville') && ok.body.descriptionHtml.includes('<strong>bold</strong>'));
  t.check('...and its numbers', ok.body.numbers.some((n) => n.label === 'People served' && n.value === '24'), JSON.stringify(ok.body.numbers));
  t.check('...and its latest public story with a link', ok.body.story && ok.body.story.title === 'Pin public story' && ok.body.story.url === '/stories/pin-public-story', JSON.stringify(ok.body.story));

  // --- photos: only the one with consent that is not waiting for review
  const photoIds = ok.body.photos.map((p) => p.src.split('/')[2]);
  t.check('the photo with consent is in the response', photoIds.includes(goodPhoto), photoIds.join(','));
  t.check('a photo awaiting review is not', !ok.text.includes(reviewPhoto));
  t.check('a photo of someone who never consented is not', !ok.text.includes(noConsentPhoto));
  t.check('a photo of someone who withdrew is not', !ok.text.includes(withdrawnPhoto));
  t.check('only the one good photo is returned', photoIds.length === 1, String(photoIds.length));

  // --- stories: unpublished and future-dated ones are not there
  t.check('a story dated in the future is not in the response', !ok.text.includes('Pin future story') && !ok.text.includes('pin-future-story'));
  t.check('an unpublished story is not in the response', !ok.text.includes('Pin unpublished story') && !ok.text.includes('pin-unpublished-story'));

  // --- a business adds its own figures and a link to its page
  const business = (await sql(`select p.id, p.slug from core.project p join core.project_type t on t.id = p.project_type_id where t.code = 'business' and p.is_active and p.latitude is not null limit 1`))[0];
  const biz = await get(business.id);
  t.check('a business returns its profile link and employment figures', biz.status === 200 && biz.body.business === true && biz.body.profileUrl === `/businesses/${business.slug}` && biz.body.numbers.some((n) => n.label === 'People employed'), biz.text.slice(0, 120));

  // --- bad ids are a 404, never a 500
  const bad = ['abc', '0', '-1', '007', '1.5', '1e3', '99999999999999999999', '2147483648', '999999999'];
  for (const id of bad) {
    const res = await get(id);
    t.check(`/impact/pin/${id} is a 404`, res.status === 404 && (!res.body || res.body.error === 'not_found'), `${res.status} ${res.text.slice(0, 60)}`); // all-digit ids too big for an integer get the site's own 404 page
  }

  // --- a place that is no longer active is not public
  await sql('update core.project set is_active = false where id = ?', [project.id]);
  const gone = await get(project.id);
  t.check('an inactive place is a 404', gone.status === 404 && !gone.text.includes('Pin test project'), `${gone.status}`);
});
