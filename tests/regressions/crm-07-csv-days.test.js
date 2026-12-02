// CRM-07 (and the CSV parts of CRM-11): dates in the CSV and its file name use
// the display time zone, the same day the screens show, and the file is named
// sr-c-contacts-YYYY-MM-DD.csv.
//
// Run it twice, to prove the server's own time zone no longer matters:
//   node tests/regressions/crm-07-csv-days.test.js
//   TZ=UTC node tests/regressions/crm-07-csv-days.test.js
//
// The inquiry is sent at 03:30 UTC on December 2, which is the evening of
// December 1 in Denver (the default display zone): the old CSV said Dec 2
// while the list said Dec 1.

const t = require('./lib')(__filename);

// A small CSV reader: quoted cells, doubled quotes, line breaks inside quotes.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const zone = process.env.DISPLAY_TIMEZONE || 'America/Denver';
  const dayIn = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  console.log(`(server time zone: ${process.env.TZ || 'machine default'}, display zone: ${zone})`);

  const sent = new Date('2026-12-02T03:30:00Z');
  const expectedDay = dayIn(sent);
  const statusNew = (await sql(`select id from crm.contact_status where code = 'new'`))[0].id;
  const typeId = (await sql(`select id from crm.inquiry_type order by id limit 1`))[0].id;
  const make = async (first, last, email, phone, job = null) => {
    const [{ id }] = await sql(`insert into crm.contact (first_name, last_name, email, phone, job_title, contact_status_id) values (?, ?, ?, ?, ?, ?) returning id`, [first, last, email, phone, job, statusNew]);
    await sql(`insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at, submitted_at) values (?, ?, 'Hello', '/contact', now(), ?)`, [id, typeId, sent.toISOString()]);
    return id;
  };
  await make('Evening', 'Sender', 'evening.sender@example.org', '+677 12345');
  await make('Mononym', '', 'mononym@example.org', '+1 (801) 555-0100');
  await make('=Formula', 'Guard', 'formula.guard@example.org', '+cmd|calc');
  await make('Hyphen', 'Phone', 'hyphen.phone@example.org', '-5551234', '@boss');

  const res = await admin.get('/admin/inquiries/export.csv?scope=all');
  t.check('the export answers', res.status === 200 && res.headers.get('content-type').startsWith('text/csv'), String(res.status));
  const disposition = res.headers.get('content-disposition');
  const file = (disposition.match(/filename="([^"]+)"/) || [])[1];
  t.check('the file is named sr-c-contacts-YYYY-MM-DD.csv', /^sr-c-contacts-\d{4}-\d{2}-\d{2}\.csv$/.test(file), file);
  t.check("...with today's day in the display time zone", file === `sr-c-contacts-${dayIn(new Date())}.csv`, `${file} vs ${dayIn(new Date())}`);

  const rows = parseCsv(res.text);
  const header = rows[0];
  const col = (name) => header.indexOf(name);
  const byEmail = (email) => rows.find((r) => r[col('Email')] === email);
  const evening = byEmail('evening.sender@example.org');
  t.check('the first and latest inquiry dates use the display zone, not UTC', evening && evening[col('First inquiry date')] === expectedDay && evening[col('Latest inquiry date')] === expectedDay, evening ? `${evening[col('First inquiry date')]} (expected ${expectedDay})` : 'row missing');
  t.check('...and that day differs from the UTC day (the test would catch the old bug)', expectedDay !== '2026-12-02', expectedDay);

  // The screens show the same day.
  const list = (await admin.get('/admin/contacts?q=evening.sender')).text;
  const [, monthDay] = expectedDay.match(/^\d{4}-(\d{2}-\d{2})$/);
  const label = new Date(`2026-${monthDay}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  t.check(`the contact list shows the same day (${label})`, list.includes(`${label}, 2026`), label);
  const inquiryId = (await sql(`select i.id from crm.inquiry i join crm.contact c on c.id = i.contact_id where c.email = 'evening.sender@example.org'`))[0].id;
  t.check('the inquiry page shows the same day', (await admin.get(`/admin/inquiries/${inquiryId}`)).text.includes(`${label}, 2026`));

  // Phone numbers: a plain phone number is left alone, anything that could be a formula is guarded.
  t.check('a plain +677 phone number is not prefixed', evening[col('Phone')] === '+677 12345', evening[col('Phone')]);
  t.check('a plain phone number with brackets and spaces is not prefixed', byEmail('mononym@example.org')[col('Phone')] === '+1 (801) 555-0100', byEmail('mononym@example.org')[col('Phone')]);
  t.check('a "+" value that is not a phone number keeps the guard', byEmail('formula.guard@example.org')[col('Phone')] === "'+cmd|calc");
  t.check('a phone-like value starting with a hyphen keeps the guard', byEmail('hyphen.phone@example.org')[col('Phone')] === "'-5551234");
  t.check('a name starting with = keeps the guard', byEmail('formula.guard@example.org')[col('Name')] === "'=Formula Guard");
  t.check('a role starting with @ keeps the guard', byEmail('hyphen.phone@example.org')[col('Job title')] === "'@boss");
  t.check('a one-word name has no placeholder', byEmail('mononym@example.org')[col('Name')] === 'Mononym', byEmail('mononym@example.org')[col('Name')]);
  t.check('no date column uses a UTC-style timestamp', rows.slice(1).every((r) => !/T\d{2}:\d{2}/.test(r.join('|'))));
});
