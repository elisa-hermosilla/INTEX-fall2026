// ENT-07: the typed-number check of the Donor Newsletter. Before v0.4 a
// month name was matched without a word boundary, so "15 market vendors" was
// read as the date "15 Mar" and a typed figure slipped through unflagged,
// while list numbers, phone numbers, PO boxes, times, "COVID-19", ordinals
// and school years were flagged although they are not figures.
//
// ENT-06: anything that looks like a placeholder but is not a valid one
// ({{f1}}, {{F}}, {{total}}, {F2}, {{F 3}}) blocks approval and is
// highlighted. Before, only an unknown number ({{F99}}) did.
//
// ERR-04: a text containing the private-use characters the code uses as
// internal markers must not crash the page.
//
// These are unit tests of src/services/donor-updates.js (no pages involved),
// plus one check through the real approve button.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const updates = require('../../src/services/donor-updates');
  const figures = [{ id: 11, sort_order: 1, label: 'People served, total', value: 1059, unit: 'people' }, { id: 12, sort_order: 2, label: 'Field visits', value: 7, unit: 'visits' }];
  const numbers = (text) => updates.check(text, figures).rawNumbers;
  const flagged = (text, expected) => {
    const got = numbers(text);
    t.check(`flagged: "${text}"`, JSON.stringify(got) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
  };
  const clean = (text) => {
    const got = numbers(text);
    t.check(`not flagged: "${text}"`, got.length === 0, `got ${JSON.stringify(got)}`);
  };

  // --- ENT-07: every "missed" example in the finding is now flagged
  flagged('We trained 15 market vendors this year.', ['15']);
  flagged('12 marine mechanics finished the course.', ['12']);
  flagged('Crews reached 25 separate villages.', ['25']);
  flagged('The yard now employs 20 decent builders.', ['20']);
  // ... and so are the figures the check always caught
  flagged('about 40 families', ['40']);
  flagged('1,250 people', ['1,250']);
  flagged('3 water tanks', ['3']);
  flagged('SBD 12,500.50', ['12,500.50']);
  flagged('40% of households', ['40']);
  flagged('20261 is not a year', ['20261']);
  flagged('March 15,000 people came', ['15,000']);
  flagged('15 to 20 market vendors', ['15', '20']);
  flagged('about 3 may be enough', ['3']);

  // --- ENT-07: every "flagged though not a figure" example in the finding is now left alone
  clean('1. First point\n2. Second point\n3) Third point');
  clean('Write to PO Box 739, Honiara.');
  clean('Call us on +677 715 0132.');
  clean('The office is open 9:30 am to 4 pm.');
  clean('Since COVID-19 the clinic has reopened.');
  clean('Skills for the 21st century.');
  clean('In the 2025-26 school year fees were paid.');

  // --- dates were never flagged, and still are not
  for (const date of ['December 1, 2026', 'Dec 1', '1 December 2026', '1st of December', 'November 2026', 'Nov. 2026', 'Nov 1 to Nov 30', 'November 1-30', 'November 1-30, 2026', '1 to 30 November', '12/01/2026', '2026-12-01', 'in 2026', 'Q3 2026', 'On 4 May 2026 we met.']) clean(date);

  // A date and a figure in one sentence: only the figure.
  flagged('Between October 1 and December 1, 2026, crews installed 12 tanks.', ['12']);
  // Digits inside a link address are not prose.
  clean('Read [the report](https://example.org/reports/2026/123).');

  // --- ENT-06: placeholders
  const problems = (text) => updates.check(text, figures).unknown;
  t.check('{{F1}} and {{ F2 }} are valid', problems('We served {{F1}} people on {{ F2 }} visits.').length === 0, JSON.stringify(problems('We served {{F1}} people on {{ F2 }} visits.')));
  for (const bad of ['{{F99}}', '{{f1}}', '{{F}}', '{{total}}', '{F2}', '{{F 3}}', '{{F1}']) {
    const got = problems(`We served ${bad} people.`);
    t.check(`${bad} is reported as not valid`, got.length === 1, JSON.stringify(got));
  }
  t.check('a mistyped placeholder is not also reported as a typed number', numbers('We served {F2} people and {{F 3}} more.').length === 0, JSON.stringify(numbers('We served {F2} people and {{F 3}} more.')));
  const html = updates.renderAdmin({ id: 5, body: 'We served {{F1}} people, {{f1}} and {F2}, and 15 market vendors.' }, figures);
  t.check('the preview links the valid figure', html.includes('/admin/updates/5/figures/11') && html.includes('>1,059<'), html);
  t.check('the preview highlights {{f1}} and {F2}', html.includes('bad-placeholder') && html.includes('{{f1}}') && html.includes('{F2}'), html);
  t.check('the preview highlights the typed number', /<mark class="raw-number"[^>]*>15<\/mark>/.test(html), html);
  t.check('the emailed text keeps the valid figure only', updates.fillPlaceholders('{{F1}} and {{f1}}', figures) === '1,059 and {{f1}}');

  // --- ERR-04: private-use marker characters in the text
  let crashed = null;
  let rendered = '';
  try {
    rendered = updates.renderAdmin({ id: 5, body: 'Before  after {{F1}} ?x and 9.' }, figures);
  } catch (err) {
    crashed = err;
  }
  t.check('private-use marker characters in the text do not crash the preview', !crashed && rendered.includes('1,059') && !/[-]/.test(rendered), crashed ? crashed.message : rendered);

  // --- through the real pages: a draft with a mistyped placeholder cannot be approved
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const made = await admin.submit('/admin/updates', { title: 'Placeholder test', start: '2026-01-01', end: '2026-06-30' }, '/admin/updates/new');
  const page = made.location;
  t.check('a newsletter can be created', made.status >= 300 && made.status < 400 && /^\/admin\/updates\/\d+$/.test(String(page)), `${made.status} ${page}`);
  const id = Number(String(page).split('/').pop());
  const save = (body, extra = {}) => admin.submit(page, { title: 'Placeholder test', body, ...extra }, page);
  const withBad = await save('Dear friends, we served {{f1}} people.');
  t.check('the draft with {{f1}} is saved', withBad.status >= 300 && withBad.status < 400, String(withBad.status));
  const shown = await admin.get(page);
  t.check('the page says it is not a valid placeholder, and Approve is disabled', shown.text.includes('not valid placeholders') && /<button class="button" type="submit" disabled>/.test(shown.text));
  await admin.submit(`${page}/approve`, {}, page);
  t.check('approving it is refused', (await sql('select status from cms.donor_update where id = ?', [id]))[0].status === 'draft');
  await save('Dear friends, we served {{F1}} people.');
  await admin.submit(`${page}/approve`, {}, page);
  t.check('with the placeholder fixed it can be approved', (await sql('select status from cms.donor_update where id = ?', [id]))[0].status === 'approved');

  // ERR-05: text over the limit is refused, not cut; ERR-03: impossible dates are refused.
  await admin.submit(`${page}/unapprove`, {}, page);
  const long = await save('x'.repeat(20001));
  const kept = (await sql('select length(body) n from cms.donor_update where id = ?', [id]))[0].n;
  t.check('text over 20,000 characters is refused with a message, and nothing is cut or saved', long.status === 400 && long.text.includes('20,000') && kept < 100, `${long.status}, saved length ${kept}`);
  for (const [start, end] of [['2026-02-31', '2026-03-10'], ['0000-01-01', '2026-03-10'], ['2026-01-01', '2026-13-01']]) {
    const res = await admin.submit('/admin/updates', { title: 'Bad dates', start, end }, '/admin/updates/new');
    t.check(`a period of ${start} to ${end} is refused with a message`, res.status === 400 && /real date|does not exist|cannot be before/.test(res.text), String(res.status));
  }
  // ERR-04: marker characters typed into the form are removed on save, and the page still opens.
  await save('Marker  text {{F1}}.');
  const after = await admin.get(page);
  const stored = (await sql('select body from cms.donor_update where id = ?', [id]))[0].body;
  t.check('marker characters are removed on save and the page opens', after.status === 200 && !/[-]/.test(stored), `${after.status} ${JSON.stringify(stored)}`);
  // ERR-02: ids in the address.
  for (const bad of ['99999999999', '0x1', '1e0', '1.0']) {
    const res = await admin.get(`/admin/updates/${bad}`);
    t.check(`/admin/updates/${bad} is not found`, res.status === 404, String(res.status));
  }
});
