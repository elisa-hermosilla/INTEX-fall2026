// Demo data: rebuilds the same realistic demo every time it runs.
//
// WARNING: this clears projects, field entries, photos, contacts, inquiries,
// stories, university board data and donor updates, then inserts the demo
// set. Staff accounts, lookups, page text structure, the audit log and the
// AI call log are kept. Tell the team before running it on a shared database.
//
// Usage: npm run db:seed

const crypto = require('node:crypto');
const sharp = require('sharp');
const config = require('../config');
const knex = require('./knex');
const storage = require('../storage');
const images = require('../services/images');
const accounts = require('../services/accounts');
const INQUIRIES = require('./seed-data/inquiries');

const DEMO_PASSWORD = 'SrcaDemo-2026';
const DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------- helpers
// The same name always gives the same UUID, so a rerun recreates identical
// ids (and overwrites the same stored photo files instead of piling up new ones).
function uid(name) {
  const h = crypto.createHash('md5').update(`srca-demo:${name}`).digest('hex').split('');
  h[12] = '4';
  h[16] = '8';
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

const daysAgo = (n, hour = 15) => {
  const d = new Date(Date.now() - n * DAY);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
};
const dateOnly = (d) => d.toISOString().slice(0, 10);
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function lookup(table, key = 'code') {
  const rows = await knex(table).select('id', key);
  return Object.fromEntries(rows.map((r) => [r[key], r.id]));
}

// A simple placeholder picture with a caption, so demo pages have real image
// files to resize, serve and check consent on.
async function demoImage(caption, hue) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200" viewBox="0 0 1600 1200">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue},55%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},50%,38%)"/></linearGradient></defs>
    <rect width="1600" height="1200" fill="url(#g)"/>
    <circle cx="1250" cy="280" r="150" fill="hsl(45,90%,80%)" opacity="0.85"/>
    <path d="M0 900 Q400 760 800 880 T1600 840 V1200 H0Z" fill="hsl(${(hue + 150) % 360},35%,30%)" opacity="0.75"/>
    <path d="M0 1010 Q500 900 900 1000 T1600 960 V1200 H0Z" fill="hsl(${(hue + 170) % 360},40%,22%)" opacity="0.8"/>
    <text x="80" y="140" font-family="Arial, sans-serif" font-size="44" font-weight="700" fill="#ffffff" opacity="0.9">DEMO PHOTO</text>
    <text x="80" y="210" font-family="Arial, sans-serif" font-size="52" fill="#ffffff">${caption.replace(/&/g, '&amp;')}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
}

// The smallest valid one-page PDF, for the accountability documents.
function demoPdf(title) {
  const text = title.replace(/[()\\]/g, '');
  const stream = `BT /F1 20 Tf 72 720 Td (${text}) Tj 0 -32 Td /F1 12 Tf (Demo placeholder document. Replace with the real file.) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => {
    pdf += `${String(o).padStart(10, '0')} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

// ---------------------------------------------------------------- demo content
const USERS = [
  { key: 'admin', first: 'Alex', last: 'Morgan', email: 'admin.demo@example.org', roles: ['admin'], lang: 'en' },
  { key: 'editor', first: 'Mele', last: 'Tavake', email: 'editor.demo@example.org', roles: ['editor'], lang: 'en' },
  { key: 'viewer', first: 'Sarah', last: 'Whitney', email: 'viewer.demo@example.org', roles: ['viewer'], lang: 'en' },
  { key: 'field', first: 'John', last: 'Sade', email: 'field.demo@example.org', roles: ['field_staff'], lang: 'en' },
  { key: 'field2', first: 'Ruth', last: 'Manu', email: 'field2.demo@example.org', roles: ['field_staff'], lang: 'pis' },
];

// Real Solomon Islands places; the projects themselves are invented.
const PROJECTS = [
  { key: 'school', name: 'Tuvaruhu Community School Support', type: 'project', pillar: 'education', village: 'Tuvaruhu', province: 'Honiara (Capital Territory)', lat: -9.4456, lng: 159.9729, start: '2025-03-10', served: [42, 55, 61, 68], desc: 'School supplies, desks and after-school reading help for primary students.' },
  { key: 'literacy', name: 'Auki Adult Literacy Classes', type: 'project', pillar: 'education', village: 'Auki', province: 'Malaita', lat: -8.7676, lng: 160.7034, start: '2025-06-02', served: [18, 24, 27, 31], desc: 'Evening reading and writing classes for adults, taught in Pijin and English.' },
  { key: 'skills', name: 'Gizo Youth Skills Training', type: 'project', pillar: 'education', village: 'Gizo', province: 'Western', lat: -8.103, lng: 156.8419, start: '2025-09-15', served: [12, 16, 19, 22], desc: 'Carpentry, small-engine repair and computer basics for school leavers.' },
  { key: 'wells', name: 'Visale Clean Water Wells', type: 'project', pillar: 'basic_needs', village: 'Visale', province: 'Guadalcanal', lat: -9.253, lng: 159.7, start: '2025-04-20', served: [85, 120, 140, 165], desc: 'Hand-pump wells that bring clean water within a short walk of every household.' },
  { key: 'tanks', name: 'Buala Rainwater Tanks', type: 'project', pillar: 'basic_needs', village: 'Buala', province: 'Isabel', lat: -8.145, lng: 159.592, start: '2025-08-01', served: [36, 48, 60, 72], desc: 'Rainwater tanks and guttering for homes and the village clinic.' },
  { key: 'shelter', name: 'Kirakira Shelter Repairs for Widows', type: 'project', pillar: 'basic_needs', village: 'Kirakira', province: 'Makira-Ulawa', lat: -10.4544, lng: 161.9205, start: '2025-10-12', served: [6, 9, 11, 14], desc: 'Roof and wall repairs so widows and their children have a dry, safe home.' },
  { key: 'mothers', name: 'Lata Mothers’ Supplies', type: 'project', pillar: 'basic_needs', village: 'Lata', province: 'Temotu', lat: -10.725, lng: 165.797, start: '2026-01-18', served: [20, 26, 30, 34], desc: 'Food staples, soap and baby supplies for mothers of young children.' },
  { key: 'bakery', name: 'Honiara Bakery', type: 'business', pillar: 'job_creation', village: 'Honiara', province: 'Honiara (Capital Territory)', lat: -9.4333, lng: 159.95, start: '2025-05-05', employees: [8, 9, 10, 12, 13, 14], revenue: [42000, 45500, 49000, 53000, 57500, 61000], desc: 'Bakes bread and buns each morning for shops and schools, and trains bakers on the job.' },
  { key: 'coconut', name: 'Munda Coconut Oil Press', type: 'business', pillar: 'job_creation', village: 'Munda', province: 'Western', lat: -8.327, lng: 157.263, start: '2025-07-21', employees: [5, 5, 6, 7, 8, 9], revenue: [18000, 19500, 22000, 24500, 27000, 30000], desc: 'Presses virgin coconut oil from coconuts bought from local growers.' },
  { key: 'sewing', name: 'Auki Sewing Workshop', type: 'business', pillar: 'job_creation', village: 'Auki', province: 'Malaita', lat: -8.77, lng: 160.7, start: '2025-11-03', employees: [6, 7, 8, 9, 10, 11], revenue: [15000, 16500, 18500, 21000, 23500, 26000], desc: 'Sews school uniforms and church clothing, employing women from nearby villages.' },
];

const GOALS = {
  education: ['Every child in a partner school has the books and desk they need.', 'Adults who missed school can read, write and keep simple records.', 'School leavers gain a skill that leads to paid work.'],
  basic_needs: ['Clean water within a ten-minute walk of every partner household.', 'Widows and mothers have a dry, safe home.', 'Communities can maintain their own wells and tanks.'],
  job_creation: ['Start small businesses that hire from the community.', 'Help each employee learn to hold a steady job.', 'Bring each business to the point where it pays its own way.'],
};

const BOARD = [
  ['Elder Thomas Hale', 'Board chair', 'Co-founded SRCA in 2025 while serving in Honiara. Thirty years in school administration.'],
  ['Sister Margaret Hale', 'Executive director', 'Co-founder. Leads day-to-day work and partnerships in the United States.'],
  ['Nelson Kaoni', 'Country director', 'Born in Malaita. Oversees all projects and businesses in the Solomon Islands.'],
  ['Dr. Lydia Fonoti', 'Board member', 'Public health physician focused on water and sanitation in the Pacific.'],
  ['Robert Jensen', 'Board member', 'Retired accountant. Chairs the finance and audit committee.'],
];

const STORIES = [
  { key: 'story-wells', project: 'wells', days: 40, person: 'Anna Vouza', title: 'Clean water five minutes from home', hue: 190,
    note: 'Anna used to walk 40 minutes each way to the river with her daughters. Now the pump is close to her house. She says the girls get to school on time and nobody has been sick from the water since the well opened.',
    body: 'For years, fetching water shaped every morning in Visale. Mothers and daughters walked forty minutes to the river and forty minutes back before the day could start.\n\nThe new hand-pump well changed that. **Water is now five minutes from home.** One mother told our field staff that her girls arrive at school on time, and that no one in the family has been sick from the water since the well opened.\n\nThe village has chosen two people to look after the pump, and SRCA is training them to keep it working.' },
  { key: 'story-bakery', project: 'bakery', days: 75, person: 'Joseph Tara', title: 'From first job to head baker', hue: 30,
    note: 'Joseph had never had a paid job before the bakery. He started on cleaning, learned the ovens, and now runs the early shift and trains two new workers.',
    body: 'When the Honiara Bakery opened, one of its first hires had never held a paid job. He began by cleaning trays.\n\nEighteen months later he runs the early shift. He learned the ovens, learned to plan a day’s orders, and now trains the newest workers himself.\n\nThat is the idea behind every SRCA business: *learn to hold a job first, then learn to run one.*' },
  { key: 'story-literacy', project: 'literacy', days: 110, person: 'Mary Kwaimani', title: 'Reading her own letters', hue: 280,
    note: 'Mary is 52 and joined the evening class in June. Last week she read a letter from her son in Honiara by herself for the first time.',
    body: 'At fifty-two, one student in the Auki evening class had always asked a neighbour to read her letters.\n\nShe joined the class in June. Last month she read a letter from her son in Honiara **by herself, for the first time**.\n\nShe now helps newer students with their letters before class begins.' },
];

// ---------------------------------------------------------------- steps
async function clearDemoData() {
  // Order matters: children before the rows they point at.
  await knex('page_block').update({ photo_id: null });
  await knex('inquiry_type').update({ default_owner_user_id: null });
  const tables = [
    'update_figure_entry', 'update_figure', 'donor_update',
    'progress_report', 'milestone', 'application_score', 'application', 'open_problem',
    'ai_reply_draft', 'ai_triage', 'email_message', 'contact_status_history', 'contact_note',
    'inquiry_support_type', 'inquiry_pillar', 'inquiry', 'contact',
    'story', 'content_version', 'photo_person', 'entry_edit_request',
  ];
  for (const t of tables) await knex(t).del();
  await knex('organization').update({ logo_photo_id: null });
  await knex('board_member').update({ photo_id: null });
  await knex('project').update({ photo_id: null });
  for (const t of ['entry_person', 'photo', 'field_entry', 'user_assignment', 'project', 'organization', 'board_member', 'document', 'pillar_goal']) {
    await knex(t).del();
  }
  // Restart numbering so ids (and links people share during the demo) stay the same.
  const restart = ['core.project', 'crm.organization', 'crm.contact', 'crm.inquiry', 'cms.story', 'cms.board_member', 'cms.document', 'uni.open_problem', 'uni.application', 'uni.milestone', 'cms.donor_update'];
  for (const t of restart) await knex.raw(`ALTER TABLE ${t} ALTER COLUMN id RESTART WITH 1`);
}

async function seedUsers(roleIds) {
  const passwordHash = await accounts.hashPassword(DEMO_PASSWORD);
  const ids = {};
  for (const u of USERS) {
    const existing = await knex('staff_user').whereRaw('lower(email) = ?', [u.email]).first('id');
    const fields = { first_name: u.first, last_name: u.last, email: u.email, password_hash: passwordHash, preferred_language: u.lang, is_active: true, must_change_password: false };
    if (existing) {
      await knex('staff_user').where({ id: existing.id }).update(fields);
      ids[u.key] = existing.id;
    } else {
      const [row] = await knex('staff_user').insert(fields).returning('id');
      ids[u.key] = row.id;
    }
    await knex('user_role').where({ user_id: ids[u.key] }).del();
    await knex('user_role').insert(u.roles.map((code) => ({ user_id: ids[u.key], role_id: roleIds[code] })));
  }
  return ids;
}

async function seedProjects(look) {
  const ids = {};
  for (const p of PROJECTS) {
    const [row] = await knex('project')
      .insert({
        name: p.name,
        slug: slugify(p.name),
        project_type_id: look.projectType[p.type],
        pillar_id: look.pillar[p.pillar],
        description: p.desc,
        village: p.village,
        province_id: look.province[p.province],
        latitude: p.lat,
        longitude: p.lng,
        start_date: p.start,
      })
      .returning('id');
    ids[p.key] = row.id;
  }
  return ids;
}

async function seedEntries(look, users, projects) {
  const entries = [];
  const add = (key, project, type, days, fields = {}, status = 'approved', by = 'field') => {
    const recorded = daysAgo(days, 3); // mid-afternoon in Honiara
    const reviewed = status === 'approved' || status === 'rejected';
    entries.push({
      id: uid(key),
      project_id: projects[project.key],
      entry_type_id: look.entryType[type],
      entry_date: dateOnly(recorded),
      // GPS near the project, as a phone would capture it.
      latitude: Number((project.lat + ((entries.length % 5) - 2) * 0.0012).toFixed(6)),
      longitude: Number((project.lng + ((entries.length % 3) - 1) * 0.0015).toFixed(6)),
      note: null,
      recorded_by: users[by],
      recorded_at: recorded,
      synced_at: new Date(recorded.getTime() + 5 * 60 * 60 * 1000),
      review_status_id: look.reviewStatus[status],
      reviewed_by: reviewed ? users.editor : null,
      reviewed_at: reviewed ? new Date(recorded.getTime() + 2 * DAY) : null,
      ...fields,
    });
    return entries[entries.length - 1];
  };

  PROJECTS.filter((p) => p.type === 'project').forEach((p, i) => {
    const by = i % 2 === 0 ? 'field' : 'field2';
    // Four "people served" reports over the last seven months ...
    [200, 140, 80, 30].forEach((days, n) =>
      add(`${p.key}-served-${n}`, p, 'people_served', days + i * 3, { people_served: p.served[n], note: n === 3 ? 'Count taken from the sign-in sheet.' : null }, 'approved', by)
    );
    // ... and two visits.
    [170, 55].forEach((days, n) =>
      add(`${p.key}-visit-${n}`, p, 'visit', days + i * 2, { people_served: n === 1 ? Math.round(p.served[2] / 3) : null, note: n === 0 ? 'Checked supplies and spoke with the community leader. No problems reported.' : 'Follow-up visit. Work is on schedule.' }, 'approved', by)
    );
  });

  PROJECTS.filter((p) => p.type === 'business').forEach((p, i) => {
    const by = i === 0 ? 'field' : 'field2';
    // One business-metrics report a month for six months; the newest is still waiting for review.
    [155, 125, 95, 65, 35, 5].forEach((days, n) =>
      add(`${p.key}-metrics-${n}`, p, 'business_metrics', days + i, { employees: p.employees[n], hours: p.employees[n] * 152, monthly_revenue: p.revenue[n], note: n === 5 ? 'Sales up after two new shop orders.' : null }, n === 5 ? 'pending' : 'approved', by)
    );
  });

  const P = Object.fromEntries(PROJECTS.map((p) => [p.key, p]));
  // Story entries: the raw story from the field is in "note".
  STORIES.forEach((s) => add(s.key, P[s.project], 'story', s.days, { note: s.note }, 'approved', s.project === 'bakery' ? 'field' : 'field2'));
  add('story-pending', P.skills, 'story', 3, { note: 'Three of the first carpentry students have started making school desks to sell. One has already been asked to repair the church roof.' }, 'pending', 'field');

  // Waiting for review, including the three-photo entry used to demo consent.
  add('pending-school', P.school, 'people_served', 1, { people_served: 24, note: 'Reading club on Saturday. More children came than last month.', expected_photos: 3 }, 'pending', 'field');
  add('pending-wells', P.wells, 'visit', 2, { note: 'Pump handle at well 2 is stiff. Asked the caretakers to grease it.' }, 'pending', 'field2');
  add('pending-tanks', P.tanks, 'people_served', 4, { people_served: 18 }, 'pending', 'field2');
  add('pending-mothers', P.mothers, 'people_served', 2, { people_served: 12, note: 'Second delivery this month.' }, 'pending', 'field');
  // No GPS fix on this one: it still saves and syncs.
  const noGps = add('pending-shelter', P.shelter, 'visit', 6, { note: 'Roof finished on the third house.' }, 'pending', 'field2');
  noGps.latitude = null;
  noGps.longitude = null;

  // A possible duplicate: same project, date and type from two workers.
  const dupA = add('dup-a', P.literacy, 'people_served', 8, { people_served: 29 }, 'pending', 'field');
  const dupB = add('dup-b', P.literacy, 'people_served', 8, { people_served: 31, note: 'Counted at the end of class.' }, 'pending', 'field2');
  dupB.possible_duplicate_of_id = dupA.id;

  // Rejected, with the reviewer's note.
  add('rejected-1', P.skills, 'people_served', 45, { people_served: 400, review_note: 'This number looks too high for one class. Please check and send a change request.' }, 'rejected', 'field');
  add('rejected-2', P.tanks, 'visit', 60, { note: 'test', review_note: 'Test entry, not a real visit.' }, 'rejected', 'field2');
  add('rejected-3', P.bakery, 'business_metrics', 20, { employees: 14, hours: 20, monthly_revenue: 61000, review_note: 'Duplicate of the monthly report already approved.' }, 'rejected', 'field');

  // Entries used by the edit-request examples.
  add('edit-pending', P.wells, 'people_served', 15, { people_served: 150 }, 'approved', 'field');
  const conflict = add('edit-conflict', P.school, 'visit', 18, { people_served: 18, note: 'Delivered exercise books.', version: 2 }, 'conflict', 'field');
  conflict.reviewed_by = null;
  conflict.reviewed_at = null;
  add('edit-merged', P.tanks, 'people_served', 100, { people_served: 44, version: 2 }, 'approved', 'field2');

  await knex.batchInsert('field_entry', entries, 30);

  const pending = look.editStatus.pending;
  await knex('entry_edit_request').insert([
    { id: uid('req-pending'), entry_id: uid('edit-pending'), base_version: 1, people_served: 165, reason: 'I counted again. Fifteen more people use the second pump.', requested_by: users.field, requested_at: daysAgo(3), status_id: pending },
    { id: uid('req-conflict'), entry_id: uid('edit-conflict'), base_version: 1, people_served: 21, note: 'Delivered exercise books and pencils.', reason: 'Three more students arrived after I saved.', requested_by: users.field, requested_at: daysAgo(2), status_id: look.editStatus.conflict },
    { id: uid('req-merged'), entry_id: uid('edit-merged'), base_version: 1, people_served: 44, reason: 'Typed 40 by mistake.', requested_by: users.field2, requested_at: daysAgo(98), status_id: look.editStatus.merged, resolved_by: users.editor, resolved_at: daysAgo(97) },
    { id: uid('req-rejected'), entry_id: uid('school-served-2'), base_version: 1, people_served: 610, reason: 'More students', requested_by: users.field, requested_at: daysAgo(70), status_id: look.editStatus.rejected, resolved_by: users.editor, resolved_at: daysAgo(69), resolution_note: 'The school only has 90 students. Please check the number.' },
  ]);
  return entries.length;
}

async function seedPeopleAndPhotos(users) {
  const person = (key, entryKey, name, opts = {}) => ({
    id: uid(key),
    entry_id: uid(entryKey),
    full_name: name,
    is_child: Boolean(opts.child),
    guardian_name: opts.guardian || null,
    consent_given_at: opts.noConsent ? null : daysAgo(opts.days || 30, 2),
  });

  await knex('entry_person').insert([
    ...STORIES.map((s) => person(`p-${s.key}`, s.key, s.person, { days: s.days })),
    person('p-school-1', 'pending-school', 'Selina Bako', { days: 1 }),
    person('p-school-2', 'pending-school', 'Tome Bako', { child: true, guardian: 'Selina Bako', days: 1 }),
    person('p-school-3', 'pending-school', 'David Luma', { noConsent: true }),
    person('p-wells-1', 'wells-served-3', 'Chief Samuel Kari', { days: 30 }),
    person('p-skills-1', 'story-pending', 'Henry Polo', { days: 3 }),
  ]);

  // [photo key, entry key, caption, uploader, hue, people shown]
  const photos = [
    ...STORIES.map((s) => [`ph-${s.key}`, s.key, s.title, s.project === 'bakery' ? 'field' : 'field2', s.hue, [`p-${s.key}`]]),
    ['ph-school-1', 'pending-school', 'Reading club, Tuvaruhu', 'field', 200, ['p-school-1']],
    ['ph-school-2', 'pending-school', 'Student with new books', 'field', 215, ['p-school-2']],
    ['ph-school-3', 'pending-school', 'Volunteer teacher', 'field', 230, ['p-school-3']],
    ['ph-wells-1', 'wells-served-3', 'Hand pump at Visale', 'field', 185, ['p-wells-1']],
    ['ph-wells-2', 'wells-visit-1', 'Well 2 after repairs', 'field', 170, []],
    ['ph-tanks-1', 'tanks-served-3', 'New tank at the Buala clinic', 'field2', 150, []],
    ['ph-skills-1', 'skills-served-3', 'Carpentry class, Gizo', 'field', 20, []],
    ['ph-bakery-1', 'bakery-metrics-4', 'Morning bake, Honiara Bakery', 'field', 35, []],
    ['ph-coconut-1', 'coconut-metrics-4', 'Pressing coconut oil in Munda', 'field2', 90, []],
    ['ph-sewing-1', 'sewing-metrics-4', 'School uniforms at the sewing workshop', 'field2', 320, []],
    ['ph-shelter-1', 'shelter-served-3', 'Repaired roof in Kirakira', 'field2', 10, []],
  ];
  for (const [key, entryKey, caption, by, hue, people] of photos) {
    await images.storePhoto({ buffer: await demoImage(caption, hue), id: uid(key), entryId: uid(entryKey), source: 'field', uploadedBy: users[by], altText: caption });
    if (people.length) await knex('photo_person').insert(people.map((p) => ({ photo_id: uid(key), person_id: uid(p) })));
  }
  return photos.length;
}

async function seedStories(users) {
  let first = true;
  for (const s of STORIES) {
    await knex('story').insert({
      title: s.title,
      slug: slugify(s.title),
      body: s.body,
      source_entry_id: uid(s.key),
      photo_id: uid(`ph-${s.key}`),
      is_featured: first,
      published_at: daysAgo(s.days - 4),
      created_by: users.editor,
    });
    first = false;
  }
}

async function seedSiteContent(look, users) {
  for (const [pillar, goals] of Object.entries(GOALS)) {
    await knex('pillar_goal').insert(goals.map((goal_text, i) => ({ pillar_id: look.pillar[pillar], goal_text, sort_order: i + 1 })));
  }
  await knex('board_member').insert(BOARD.map(([full_name, title, bio], i) => ({ full_name, title, bio, sort_order: i + 1 })));

  const docs = [
    ['Annual report 2025', 'annual_report', 2025],
    ['Where the money goes 2025', 'where_money_goes', 2025],
    ['Constitution and bylaws', 'governance', 2025],
    ['Financial statements 2025', 'financial_statements', 2025],
  ];
  for (const [title, type, year] of docs) {
    const fileKey = `documents/demo-${slugify(title)}.pdf`;
    await storage.save(fileKey, demoPdf(title), 'application/pdf');
    await knex('document').insert({ title, document_type_id: look.documentType[type], year, file_key: fileKey, published_at: daysAgo(90), uploaded_by: users.admin });
  }

  // Replace the bracketed placeholders in the baseline page text with demo
  // copy, so the public site reads properly. Staff edit all of this in
  // Site management. TODO(team): replace with SRCA's real wording.
  const blocks = {
    home: { hero_intro: 'We work alongside communities in Honiara and the provinces through education, basic human needs and job creation.' },
    about: {
      mission: 'To help Solomon Islanders learn, live well and earn, so families can stand on their own.',
      vision: 'Communities across the Solomon Islands where every child learns, every home has clean water, and anyone willing to work can find a job.',
      values: '- **Work alongside**, never over\n- **Self-reliance** before aid\n- **Honest numbers**, openly shared\n- **Respect** for every person and place',
      history: 'Solomon Rise & Care Association began in 2025, when a couple serving a mission in Honiara saw how far a little organised help could go. A school without desks, a village an hour from clean water, and young people with no first job were problems neighbours wanted to solve together.\n\nThe first school project opened that March and the first business, a bakery, in May. Today about 115 people work with SRCA across seven projects and three businesses.',
      legal_status: 'SRCA is a registered charitable association in the Solomon Islands, established in 2025. [TBD: registration number, US fiscal sponsor or 501(c)(3) status, and tax-deductibility details.]',
    },
    contact: { contact_name: 'Mele Tavake', contact_role: 'Partnerships coordinator, Solomon Rise & Care Association', contact_email: 'hello@example.org' },
  };
  for (const [slug, values] of Object.entries(blocks)) {
    const page = await knex('page').where({ slug }).first('id');
    for (const [block_key, text_value] of Object.entries(values)) {
      await knex('page_block').where({ page_id: page.id, block_key }).update({ text_value });
    }
  }
}

async function seedCrm(look, users) {
  const orgIds = {};
  const partners = ['Pacific Water Alliance', 'Summit Solar', 'Wasatch State University', 'Harbor Rotary Club', 'South Seas Shipping'];
  const regions = await knex('region').select('*');
  const regionId = (i) => {
    const row = i.region ? regions.find((r) => r.state_province === i.region) : regions.find((r) => r.country === (i.country || 'Other') && !r.state_province);
    return row ? row.id : null;
  };

  let count = 0;
  for (const i of INQUIRIES) {
    if (i.org && !orgIds[i.org]) {
      const order = partners.indexOf(i.org);
      const [org] = await knex('organization').insert({ name: i.org, is_public_partner: order >= 0, partner_sort_order: order >= 0 ? order + 1 : null }).returning('id');
      orgIds[i.org] = org.id;
    }
    const submitted = daysAgo(i.days, 16);
    const responded = i.status !== 'new' && !i.spam;
    const ownerId = i.owner ? users[i.owner] : null;
    const [contact] = await knex('contact')
      .insert({
        first_name: i.first,
        last_name: i.last,
        email: i.email,
        job_title: i.title || null,
        organization_id: i.org ? orgIds[i.org] : null,
        region_id: regionId(i),
        contact_status_id: look.contactStatus[i.status],
        owner_user_id: ownerId,
        newsletter_opt_in_at: i.newsletter ? submitted : null,
        created_at: submitted,
      })
      .returning('id');

    const addInquiry = async (when, message, firstResponse) => {
      const [inq] = await knex('inquiry')
        .insert({
          contact_id: contact.id,
          inquiry_type_id: look.inquiryType[i.type],
          giving_range_id: i.giving ? look.givingRange[i.giving] : null,
          academic_program: i.program || null,
          message,
          source_page: i.type === 'university' ? '/get-involved?type=university' : i.type === 'donor' ? '/get-involved?type=donor' : '/get-involved',
          contact_consent_at: when,
          submitted_at: when,
          is_spam: Boolean(i.spam),
          first_response_at: firstResponse,
        })
        .returning('id');
      await knex('inquiry_pillar').insert(i.pillars.map((p) => ({ inquiry_id: inq.id, pillar_id: look.pillar[p] })));
      await knex('inquiry_support_type').insert(i.support.map((s) => ({ inquiry_id: inq.id, support_type_id: look.supportType[s] })));
      count += 1;
      return inq.id;
    };

    await addInquiry(submitted, i.message, responded ? new Date(submitted.getTime() + DAY) : null);
    await knex('contact_note').insert({ contact_id: contact.id, author_user_id: null, body: 'Auto-reply sent to submitter.', created_at: submitted });
    await knex('contact_status_history').insert({ contact_id: contact.id, from_status_id: null, to_status_id: look.contactStatus.new, changed_at: submitted });
    if (responded) {
      await knex('contact_note').insert({ contact_id: contact.id, author_user_id: ownerId || users.editor, body: 'Replied by email and asked for a time to talk.', created_at: new Date(submitted.getTime() + DAY) });
      await knex('contact_status_history').insert({ contact_id: contact.id, from_status_id: look.contactStatus.new, to_status_id: look.contactStatus[i.status], changed_by: ownerId || users.editor, changed_at: new Date(submitted.getTime() + DAY) });
    }
    // A repeat submitter: the same email becomes one contact with several inquiries.
    if (i.email.startsWith('grace.iro')) {
      await addInquiry(daysAgo(120), 'Do you have work for people who can sew? I have a machine at home.', daysAgo(119));
      await addInquiry(daysAgo(64), 'Thank you for your reply. When does the workshop in Auki open to visitors?', daysAgo(62));
    }
  }

  // Usual owners per inquiry type (the fallback when AI triage suggests nobody).
  await knex('inquiry_type').whereIn('code', ['donor', 'university', 'volunteer_mentor']).update({ default_owner_user_id: users.editor });
  await knex('inquiry_type').whereIn('code', ['funder', 'business']).update({ default_owner_user_id: users.admin });
  return count;
}

async function seedUniversity(look, users) {
  const problems = await knex('open_problem')
    .insert([
      { title: 'Phone-friendly bookkeeping for the Honiara Bakery', pillar_id: look.pillar.job_creation, description: 'The bakery records sales and costs in a paper notebook. We need a simple way to record daily sales, costs and stock on a low-cost Android phone that works without signal, and a monthly summary the manager can understand at a glance.', skills_needed: 'Information systems, accounting', total_funding: 3000, problem_status_id: look.problemStatus.open, posted_at: daysAgo(40), created_by: users.editor },
      { title: 'Pijin reading materials for adult learners', pillar_id: look.pillar.education, description: 'Adult literacy classes in Malaita use children’s books. We need twenty short, respectful readers for adults in Solomon Islands Pijin and English on everyday topics such as health, money and letters.', skills_needed: 'Education, linguistics, graphic design', total_funding: 1500, problem_status_id: look.problemStatus.open, posted_at: daysAgo(25), created_by: users.editor },
      { title: 'Low-cost well maintenance guide', pillar_id: look.pillar.basic_needs, description: 'Village caretakers need a picture-based guide for checking and repairing hand pumps, printable in one colour.', skills_needed: 'Engineering, technical writing', total_funding: 1000, problem_status_id: look.problemStatus.draft, posted_at: null, created_by: users.editor },
    ])
    .returning('id');

  const ortiz = await knex('contact').where({ email: 'sortiz@wasatchstate.example' }).first('id');
  const james = await knex('contact').whereRaw("email like 'jfaasavalu%'").first('id');
  const apps = await knex('application')
    .insert([
      { problem_id: problems[0].id, contact_id: ortiz.id, team_name: 'Wasatch Ledger Team', university: 'Wasatch State University', program: 'MIS capstone', team_size: 4, proposal: 'We will build an offline-first web app for daily sales and costs, test it with the bakery manager over video in weeks 4 and 8, and hand over a printed guide. Two of us have built offline apps before.', submitted_at: daysAgo(30), application_status_id: look.applicationStatus.approved, report_token_hash: accounts.hash('demo-progress-report-token') },
      { problem_id: problems[1].id, contact_id: james.id, team_name: 'Pacific Readers', university: 'Brigham Pacific College', program: 'Pacific Studies', team_size: 6, proposal: 'Six students, two of whom speak Pijin, will write and illustrate twenty readers and test them with the Auki class by video.', submitted_at: daysAgo(10), application_status_id: look.applicationStatus.under_review },
    ])
    .returning('id');

  const criteria = await knex('rubric_criterion').orderBy('sort_order').select('id', 'max_points');
  const score = (app, reviewer, fractions) => criteria.map((c, i) => ({ application_id: app, criterion_id: c.id, reviewer_user_id: reviewer, score: Math.round(c.max_points * fractions[i]), scored_at: daysAgo(8) }));
  await knex('application_score').insert([
    ...score(apps[0].id, users.editor, [0.9, 0.85, 0.9, 0.8, 0.9]),
    ...score(apps[0].id, users.admin, [0.8, 0.9, 0.85, 0.75, 1]),
    ...score(apps[1].id, users.editor, [0.85, 0.7, 0.8, 0.8, 0.7]),
  ]);

  const milestones = await knex('milestone')
    .insert([
      { application_id: apps[0].id, title: 'Requirements agreed with the bakery manager', due_date: dateOnly(daysAgo(10)), amount: 500, released_at: daysAgo(6), released_by: users.admin },
      { application_id: apps[0].id, title: 'Working prototype tested on a phone', due_date: dateOnly(daysAgo(-30)), amount: 1500 },
      { application_id: apps[0].id, title: 'Final hand-over and training guide', due_date: dateOnly(daysAgo(-90)), amount: 1000 },
    ])
    .returning('id');
  await knex('progress_report').insert([
    { milestone_id: milestones[0].id, summary: 'Two video calls held with the manager. Agreed on five screens and the monthly summary layout. Requirements document attached.', submitted_at: daysAgo(9), accepted_by: users.editor, accepted_at: daysAgo(7) },
    { milestone_id: milestones[1].id, summary: 'Prototype records sales and costs offline and syncs when signal returns. Tested on a low-cost Android phone. Stock tracking still to do.', submitted_at: daysAgo(1) },
  ]);
}

// ---------------------------------------------------------------- run
async function main() {
  if (config.isProduction) throw new Error('Refusing to run: NODE_ENV is production and this script clears data.');
  console.log(`Seeding demo data on ${new URL(config.db.url).hostname} ...`);

  const look = {
    role: await lookup('role'),
    projectType: await lookup('project_type'),
    pillar: await lookup('pillar'),
    province: await lookup('province', 'name'),
    entryType: await lookup('entry_type'),
    reviewStatus: await lookup('review_status'),
    editStatus: await lookup('edit_request_status'),
    contactStatus: await lookup('contact_status'),
    inquiryType: await lookup('inquiry_type'),
    supportType: await lookup('support_type'),
    givingRange: await lookup('giving_range'),
    documentType: await lookup('document_type'),
    problemStatus: await lookup('problem_status'),
    applicationStatus: await lookup('application_status'),
  };

  await clearDemoData();
  const users = await seedUsers(look.role);
  const projects = await seedProjects(look);
  await knex('user_assignment').insert([
    ...['school', 'wells', 'bakery'].map((k) => ({ user_id: users.field, project_id: projects[k] })),
    ...['literacy', 'coconut', 'sewing', 'tanks'].map((k) => ({ user_id: users.field2, project_id: projects[k] })),
  ]);
  const entryCount = await seedEntries(look, users, projects);
  const photoCount = await seedPeopleAndPhotos(users);
  await seedStories(users);
  await seedSiteContent(look, users);
  const inquiryCount = await seedCrm(look, users);
  await seedUniversity(look, users);

  console.log(`Done: ${PROJECTS.length} projects, ${entryCount} field entries, ${photoCount} photos, ${STORIES.length} stories, ${inquiryCount} inquiries.`);
  console.log(`Test accounts (password ${DEMO_PASSWORD}):`);
  USERS.forEach((u) => console.log(`  ${u.roles.join(', ').padEnd(12)} ${u.email}`));
}

main()
  .catch((err) => {
    console.error(`Seed failed: ${err.message}`);
    console.error(err.stack);
    process.exitCode = 1;
  })
  .finally(() => knex.destroy());
