// ERR-04, ERR-06 and part of APP-07: the field app's API never crashes on a
// bad value and never quietly turns it into something else.
//
// Before v0.4, 13 inputs made the API answer 500 (the phone then retried
// them for ever), and others were stored wrong: "0x10" as 16, true as 1, a
// recorded time in 1970 or year 9999, a consent time in the future. Each one
// now gets a 4xx with a code the app can translate. The list is the one the
// tester recorded in test-evidence/a6/t01.out.

const crypto = require('node:crypto');

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const worker = client();
  await signIn(worker, 'field.demo@example.org', { next: '/app/' });
  const other = client();
  await signIn(other, 'field2.demo@example.org', { next: '/app/' });
  const send = (c, method, path, body, raw) =>
    c.send(method, path, { headers: { 'x-requested-with': 'srca-app', 'content-type': 'application/json' }, body: raw !== undefined ? raw : JSON.stringify(body) });
  const parse = (res) => { try { return JSON.parse(res.text); } catch { return {}; } };

  const boot = parse(await send(worker, 'GET', '/app/api/bootstrap'));
  const project = boot.projects.find((p) => p.type === 'project');
  const business = boot.projects.find((p) => p.type === 'business');
  const today = new Date().toISOString().slice(0, 10);
  const now = () => new Date().toISOString();
  const good = (extra = {}) => ({ project_id: project.id, entry_type: 'people_served', entry_date: today, people_served: 5, note: 'api check', recorded_at: now(), expected_photos: 0, ...extra });
  const person = (extra = {}) => ({ id: crypto.randomUUID(), name: 'Mere', is_child: false, guardian_name: null, consent_given_at: now(), ...extra });

  // Sends one entry and checks the answer: 422 with the expected code for
  // the expected field, and nothing stored.
  let refused = 0;
  async function refusedWith(name, body, field, code) {
    const id = crypto.randomUUID();
    const res = await send(worker, 'PUT', `/app/api/entries/${id}`, body);
    const data = parse(res);
    const stored = (await sql('select count(*)::int n from field.field_entry where id = ?', [id]))[0].n;
    const ok = res.status === 422 && data.error === 'invalid' && data.codes && data.codes[field] === code && typeof data.fields[field] === 'string' && stored === 0;
    if (ok) refused += 1;
    else t.check(`${name} is refused with 422 and the code "${code}"`, false, `${res.status} ${res.text.slice(0, 160)}; stored ${stored}`);
  }

  const first = await send(worker, 'PUT', `/app/api/entries/${crypto.randomUUID()}`, good());
  t.check('a good entry is accepted', first.status === 200, `${first.status} ${first.text}`);

  const cases = [
    // project
    ['project_id 1.5', good({ project_id: 1.5 }), 'project_id', 'project'],
    ['project_id "1e400"', good({ project_id: '1e400' }), 'project_id', 'project'],
    ['project_id 99999999999', good({ project_id: 99999999999 }), 'project_id', 'project'],
    ['project_id true', good({ project_id: true }), 'project_id', 'project'],
    ['project_id [3]', good({ project_id: [project.id] }), 'project_id', 'project'],
    ['project_id "0x1"', good({ project_id: '0x1' }), 'project_id', 'project'],
    // entry type: names every JavaScript object has
    ['entry_type "__proto__"', good({ entry_type: '__proto__' }), 'entry_type', 'entry_type'],
    ['entry_type "constructor"', good({ entry_type: 'constructor' }), 'entry_type', 'entry_type'],
    ['entry_type "toString"', good({ entry_type: 'toString' }), 'entry_type', 'entry_type'],
    ['entry_type "hasOwnProperty"', good({ entry_type: 'hasOwnProperty' }), 'entry_type', 'entry_type'],
    ['entry_type ["visit"]', good({ entry_type: ['visit'] }), 'entry_type', 'entry_type'],
    ['business metrics for a project', { ...good(), entry_type: 'business_metrics', employees: 1, hours: 1, monthly_revenue: 1 }, 'entry_type', 'business_only'],
    // dates
    ['entry_date 2026-02-30', good({ entry_date: '2026-02-30' }), 'entry_date', 'date'],
    ['entry_date 2019-12-31', good({ entry_date: '2019-12-31' }), 'entry_date', 'date_early'],
    ['entry_date 9999-12-31', good({ entry_date: '9999-12-31' }), 'entry_date', 'date'],
    ['entry_date as a number', good({ entry_date: 20261201 }), 'entry_date', 'date'],
    // the phone's clock
    ['recorded_at year -271821', good({ recorded_at: '-271821-04-20T00:00:00.000Z' }), 'recorded_at', 'recorded_at'],
    ['recorded_at 1970', good({ recorded_at: '1970-01-01T00:00:00Z' }), 'recorded_at', 'recorded_at'],
    ['recorded_at 9999', good({ recorded_at: '9999-12-31T23:59:59Z' }), 'recorded_at', 'recorded_at'],
    ['recorded_at year 275760', good({ recorded_at: '+275760-09-13T00:00:00.000Z' }), 'recorded_at', 'recorded_at'],
    ['recorded_at 0', good({ recorded_at: 0 }), 'recorded_at', 'recorded_at'],
    ['recorded_at true', good({ recorded_at: true }), 'recorded_at', 'recorded_at'],
    ['recorded_at "garbage"', good({ recorded_at: 'garbage' }), 'recorded_at', 'recorded_at'],
    ['recorded_at {}', good({ recorded_at: {} }), 'recorded_at', 'recorded_at'],
    // numbers
    ['people_served "1e3"', good({ people_served: '1e3' }), 'people_served', 'number_whole'],
    ['people_served "0x10"', good({ people_served: '0x10' }), 'people_served', 'number_whole'],
    ['people_served true', good({ people_served: true }), 'people_served', 'number_whole'],
    ['people_served false', good({ people_served: false }), 'people_served', 'number_whole'],
    ['people_served [7]', good({ people_served: [7] }), 'people_served', 'number_whole'],
    ['people_served 1.5', good({ people_served: 1.5 }), 'people_served', 'number_whole'],
    ['people_served -1', good({ people_served: -1 }), 'people_served', 'number_whole'],
    ['people_served 1e21', good({ people_served: 1e21 }), 'people_served', 'number_whole'],
    ['people_served 1000001', good({ people_served: 1000001 }), 'people_served', 'number_max'],
    ['people_served missing', good({ people_served: null }), 'people_served', 'people_served_required'],
    ['hours 1.25 (would be rounded)', { ...good({ project_id: business.id }), entry_type: 'business_metrics', employees: 1, hours: 1.25, monthly_revenue: 1 }, 'hours', 'number_tenths'],
    ['revenue 0.005 (would be rounded)', { ...good({ project_id: business.id }), entry_type: 'business_metrics', employees: 1, hours: 1, monthly_revenue: 0.005 }, 'monthly_revenue', 'number_cents'],
    ['revenue 1e-7', { ...good({ project_id: business.id }), entry_type: 'business_metrics', employees: 1, hours: 1, monthly_revenue: 1e-7 }, 'monthly_revenue', 'number_cents'],
    ['employees 100001', { ...good({ project_id: business.id }), entry_type: 'business_metrics', employees: 100001, hours: 1, monthly_revenue: 1 }, 'employees', 'number_max'],
    // note
    ['note as a number', good({ note: 12345 }), 'note', 'note_text'],
    ['note of 5001 characters', good({ note: 'x'.repeat(5001) }), 'note', 'note_long'],
    // location
    ['latitude without longitude', good({ latitude: -9.4, longitude: null }), 'location', 'location_pair'],
    ['location [true, true]', good({ latitude: true, longitude: true }), 'location', 'location'],
    ['location [[1], [2]]', good({ latitude: [1], longitude: [2] }), 'location', 'location'],
    ['location [91, 0]', good({ latitude: 91, longitude: 0 }), 'location', 'location'],
    // photos expected
    ['expected_photos -5', good({ expected_photos: -5 }), 'expected_photos', 'expected_photos'],
    ['expected_photos "abc"', good({ expected_photos: 'abc' }), 'expected_photos', 'expected_photos'],
    ['expected_photos 3.7', good({ expected_photos: 3.7 }), 'expected_photos', 'expected_photos'],
    ['expected_photos 1000000000', good({ expected_photos: 1000000000 }), 'expected_photos', 'expected_photos'],
    // people
    ['people as an object', good({ people: {} }), 'people', 'people_list'],
    ['people [null]', good({ people: [null] }), 'people', 'person_id'],
    ['people ["x"]', good({ people: ['x'] }), 'people', 'person_id'],
    ['people [[]]', good({ people: [[]] }), 'people', 'person_id'],
    ['a person with no id', good({ people: [person({ id: undefined })] }), 'people', 'person_id'],
    ['a person id that is not a UUID', good({ people: [person({ id: '12345' })] }), 'people', 'person_id'],
    ['the same person twice', (() => { const p = person(); return good({ people: [p, p] }); })(), 'people', 'person_id'],
    ['a person name as a number', good({ people: [person({ name: 5 })] }), 'people', 'person_name'],
    ['a person name of 101 characters', good({ people: [person({ name: 'x'.repeat(101) })] }), 'people', 'person_name'],
    ['is_child as the text "false"', good({ people: [person({ is_child: 'false' })] }), 'people', 'person_invalid'],
    ['a child without a guardian', good({ people: [person({ is_child: true })] }), 'people', 'guardian_required'],
    ['a consent time in year 9999', good({ people: [person({ consent_given_at: '9999-01-01T00:00:00Z' })] }), 'people', 'consent_future'],
    ['a consent time tomorrow', good({ people: [person({ consent_given_at: new Date(Date.now() + 86400000).toISOString() })] }), 'people', 'consent_future'],
    ['a consent time in 1900', good({ people: [person({ consent_given_at: '1900-01-01T00:00:00Z' })] }), 'people', 'consent_time'],
    ['a consent time in year -271821', good({ people: [person({ consent_given_at: '-271821-04-20T00:00:00.000Z' })] }), 'people', 'consent_time'],
    ['a consent time of true', good({ people: [person({ consent_given_at: true })] }), 'people', 'consent_time'],
    ['51 people', good({ people: Array.from({ length: 51 }, () => person()) }), 'people', 'too_many_people'],
    ['a story without consent', { ...good(), entry_type: 'story', note: 'A story', people: [person({ consent_given_at: null })] }, 'people', 'story_consent'],
  ];
  for (const c of cases) await refusedWith(...c);
  t.check(`all ${cases.length} bad entries are refused with 422 and their code, and nothing is stored`, refused === cases.length, `${refused} of ${cases.length}`);

  // Things that used to be stored wrong and are now right.
  const exact = crypto.randomUUID();
  await send(worker, 'PUT', `/app/api/entries/${exact}`, good({ people_served: '12', recorded_at: null, latitude: -9.4456, longitude: 159.9729, note: 'a\u0000b' }));
  const row = (await sql('select people_served, note, latitude, recorded_at from field.field_entry where id = ?', [exact]))[0];
  t.check('digits as text are accepted as the number, a missing time becomes now (not 1970), and a null character is removed',
    row && row.people_served === 12 && row.note === 'ab' && Number(row.latitude) === -9.4456 && Math.abs(new Date(row.recorded_at).getTime() - Date.now()) < 60000,
    JSON.stringify(row));

  // A person id that already belongs to another entry: the whole entry is refused.
  const shared = person();
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  await send(other, 'PUT', `/app/api/entries/${a}`, good({ entry_type: 'visit', people: [shared] }));
  const reuse = await send(worker, 'PUT', `/app/api/entries/${b}`, good({ entry_type: 'visit', people: [shared] }));
  const reuseRows = (await sql('select count(*)::int n from field.field_entry where id = ?', [b]))[0].n;
  t.check("reusing another entry's person id is refused, and the entry is not stored without that person", reuse.status === 422 && parse(reuse).codes.people === 'person_id' && reuseRows === 0, `${reuse.status} ${reuse.text}; rows ${reuseRows}`);

  // --- the request itself
  const malformed = await send(worker, 'PUT', `/app/api/entries/${crypto.randomUUID()}`, null, '{"project_id": ');
  t.check('malformed JSON is a 400 labeled as a client error', malformed.status === 400 && parse(malformed).error === 'bad_request', `${malformed.status} ${malformed.text}`);
  const huge = await send(worker, 'PUT', `/app/api/entries/${crypto.randomUUID()}`, good({ note: 'x'.repeat(300 * 1024) }));
  t.check('a body over the size limit is a 413 labeled "too_large", not "server_error"', huge.status === 413 && parse(huge).error === 'too_large', `${huge.status} ${huge.text}`);
  const many = await send(worker, 'PUT', `/app/api/entries/${crypto.randomUUID()}`, good({ people: Array.from({ length: 1500 }, () => person()) }));
  t.check('1,500 people is a 4xx, not a 500', many.status >= 400 && many.status < 500, `${many.status} ${many.text}`);
  const badId = await send(worker, 'PUT', '/app/api/entries/not-a-uuid', good());
  t.check('an entry id that is not a UUID is a 400 "bad_id"', badId.status === 400 && parse(badId).error === 'bad_id', `${badId.status} ${badId.text}`);

  // --- the "who am I" header
  const claim = (value) => worker.send('GET', '/app/api/bootstrap', { headers: { 'x-requested-with': 'srca-app', 'x-srca-user': value } });
  const me = boot.user.id;
  t.check('X-SRCA-User must be the exact id ("5.0" and "0x5" are refused)',
    (await claim(String(me))).status === 200 && (await claim(`${me}.0`)).status === 401 && (await claim(`0x${me.toString(16)}`)).status === 401 && (await claim('garbage')).status === 401);

  // --- change requests
  const req = (extra = {}) => ({ entry_id: exact, base_version: 1, project_id: project.id, entry_date: today, people_served: 13, note: 'changed', reason: 'Counted again.', ...extra });
  const requestCases = [
    ['project_id 1.5', req({ project_id: 1.5 }), 'project_id', 'project'],
    ['base_version 3000000000', req({ base_version: 3000000000 }), 'base_version', 'base_version'],
    ['base_version "garbage"', req({ base_version: 'garbage' }), 'base_version', 'base_version'],
    ['base_version 1e99', req({ base_version: 1e99 }), 'base_version', 'base_version'],
    ['base_version missing', req({ base_version: undefined }), 'base_version', 'base_version'],
    ['no reason', req({ reason: '' }), 'reason', 'reason'],
    ['a reason of 2,001 characters', req({ reason: 'x'.repeat(2001) }), 'reason', 'reason_long'],
    ['a reason that is not text', req({ reason: ['a'] }), 'reason', 'reason'],
    ['people_served "0x10"', req({ people_served: '0x10' }), 'people_served', 'number_whole'],
  ];
  let requestsRefused = 0;
  for (const [name, body, field, code] of requestCases) {
    const id = crypto.randomUUID();
    const res = await send(worker, 'PUT', `/app/api/edit-requests/${id}`, body);
    const data = parse(res);
    const stored = (await sql('select count(*)::int n from field.entry_edit_request where id = ?', [id]))[0].n;
    if (res.status === 422 && data.codes && data.codes[field] === code && stored === 0) requestsRefused += 1;
    else t.check(`change request: ${name} is refused with "${code}"`, false, `${res.status} ${res.text.slice(0, 160)}`);
  }
  t.check(`all ${requestCases.length} bad change requests are refused with 422 and their code`, requestsRefused === requestCases.length, `${requestsRefused} of ${requestCases.length}`);

  const requestId = crypto.randomUUID();
  const made = await send(worker, 'PUT', `/app/api/edit-requests/${requestId}`, req({ reason: 'x\u0000y' }));
  const stored = (await sql('select reason, base_version from field.entry_edit_request where id = ?', [requestId]))[0];
  t.check('a good change request is accepted (a null character in the reason is removed)', made.status === 200 && stored && stored.reason === 'xy', `${made.status} ${made.text} ${JSON.stringify(stored)}`);
  const replay = await send(worker, 'PUT', `/app/api/edit-requests/${requestId}`, req());
  t.check('sending it again is a harmless repeat for the same worker', replay.status === 200 && parse(replay).already === true, `${replay.status} ${replay.text}`);
  const stranger = await send(other, 'PUT', `/app/api/edit-requests/${requestId}`, req());
  t.check("another worker replaying that id is told it is taken, not \"already saved\"", stranger.status === 409 && parse(stranger).error === 'id_in_use', `${stranger.status} ${stranger.text}`);

  // --- photos: who is in the photo
  const photoRes = await worker.send('PUT', `/app/api/photos/${crypto.randomUUID()}?entry=${exact}&people=garbage,${crypto.randomUUID()}`, { headers: { 'x-requested-with': 'srca-app', 'content-type': 'image/jpeg' }, body: Buffer.from('not used') });
  t.check('a photo whose people list holds something that is not an id is refused with a code', photoRes.status === 422 && parse(photoRes).codes.people === 'person_id', `${photoRes.status} ${photoRes.text}`);

  // --- settings
  const lang = await send(worker, 'POST', '/app/api/settings', { language: ['pis'] });
  t.check('a language that is not English or Pijin is refused, not guessed', lang.status === 422, `${lang.status} ${lang.text}`);
  const langOk = await send(worker, 'POST', '/app/api/settings', { language: 'pis' });
  t.check('choosing Pijin is saved', langOk.status === 200 && (await sql("select preferred_language from core.staff_user where email = 'field.demo@example.org'"))[0].preferred_language === 'pis');

  // --- bootstrap carries only what the app shows (LOAD-15)
  const unassigned = boot.projects.filter((p) => !p.assigned);
  t.check('the bootstrap sends a description only for the worker\'s own projects',
    unassigned.length > 0 && unassigned.every((p) => !('description' in p)) && boot.projects.every((p) => p.name && p.pillar && p.type),
    `${unassigned.length} unassigned projects`);
  t.check('the bootstrap sends role codes and each entry\'s project name (for the Pijin names and deactivated projects)',
    Array.isArray(boot.user.roleCodes) && boot.user.roleCodes.includes('field_staff') && boot.entries.every((e) => typeof e.project_name === 'string'));

});
