// Demo data: rebuilds the same demo every time it runs.
//
// WARNING: this clears projects, field entries, photos, contacts, inquiries,
// stories, university board data and donor updates, then inserts the demo
// set. Staff accounts, lookups, page text structure, the audit log and the
// AI call log are kept. Tell the team before running it on a shared database.
//
// What is real and what is invented (v0.2):
//   REAL      mission, vision, values, tagline, history, founder bios, legal
//             status and contact details (from SR&C's company profile and
//             founders bio), and the photos SR&C gave the team.
//   INVENTED  projects, businesses, field entries, numbers, stories,
//             inquiries, and anything marked TODO(team).
//
// Photos: run `npm run photos:import` first. It copies SR&C's photos into
// file storage and writes a manifest this script reads. Without it the seed
// still works but uses plain placeholder pictures.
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
const REAL_PHOTOS = require('./seed-data/photos');

const DEMO_PASSWORD = 'SrcaDemo-2026';
const DAY = 24 * 60 * 60 * 1000;
const PHOTO_MANIFEST_KEY = 'photos/srandc/manifest.json'; // written by scripts/import-photos.js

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
const photoId = (slug) => uid(`real-${slug}`);

async function lookup(table, key = 'code') {
  const rows = await knex(table).select('id', key);
  return Object.fromEntries(rows.map((r) => [r[key], r.id]));
}

// A simple placeholder picture with a caption. Used for the entries that are
// still waiting for review (so the consent examples never involve a real
// person's photo), and for everything when the real photos were not imported.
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

// The smallest valid one-page PDF, for the public documents.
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
  { key: 'admin', first: 'Alex', last: 'Morgan', email: 'admin.demo@example.org', roles: ['admin', 'field_staff'], lang: 'en' },
  { key: 'editor', first: 'Mele', last: 'Tavake', email: 'editor.demo@example.org', roles: ['editor'], lang: 'en' },
  { key: 'viewer', first: 'Sarah', last: 'Whitney', email: 'viewer.demo@example.org', roles: ['viewer'], lang: 'en' },
  { key: 'field', first: 'John', last: 'Sade', email: 'field.demo@example.org', roles: ['field_staff'], lang: 'en' },
  { key: 'field2', first: 'Ruth', last: 'Manu', email: 'field2.demo@example.org', roles: ['field_staff'], lang: 'pis' },
];

// Real Solomon Islands places and SR&C's real program areas (school fees and
// uniforms, water tanks, WASH stations and sinks, home repair, small business
// classes). The projects, businesses and their numbers are invented.
// "photo" is the primary photo: a name from seed-data/photos.js.
const PROJECTS = [
  { key: 'fees', name: 'Honiara School Fees and Uniforms', type: 'project', pillar: 'education', village: 'Honiara', province: 'Honiara (Capital Territory)', lat: -9.4456, lng: 159.9729, start: '2025-03-10', served: [42, 55, 61, 68], photo: 'education-2', desc: 'Tuition fees, uniforms and books for children from nursery to Form 7 whose families have no steady income.' },
  { key: 'mentoring', name: 'Auki School Supplies and Mentoring', type: 'project', pillar: 'education', village: 'Auki', province: 'Malaita', lat: -8.7676, lng: 160.7034, start: '2025-06-02', served: [18, 24, 27, 31], photo: 'education-1', desc: 'School essentials for families in genuine need, and mentors who encourage students to stay in school and do well.' },
  { key: 'tanks', name: 'Visale Water Tanks', type: 'project', pillar: 'basic_needs', village: 'Visale', province: 'Guadalcanal', lat: -9.253, lng: 159.7, start: '2025-04-20', served: [85, 120, 140, 165], photo: 'water-tank-1', desc: 'Rainwater tanks on block stands beside family homes, so safe drinking water is a few steps from the door.' },
  { key: 'wash', name: 'Buala WASH Stations and Sinks', type: 'project', pillar: 'basic_needs', village: 'Buala', province: 'Isabel', lat: -8.145, lng: 159.592, start: '2025-08-01', served: [36, 48, 60, 72], photo: 'wash-station', desc: 'Concrete wash stations, washing sinks and bathrooms that help families stay clean and prevent disease.' },
  { key: 'homes', name: 'Kirakira Home Repair and Construction', type: 'project', pillar: 'basic_needs', village: 'Kirakira', province: 'Makira-Ulawa', lat: -10.4544, lng: 161.9205, start: '2025-10-12', served: [6, 9, 11, 14], photo: 'home-repair-after', desc: 'Structural repairs and new small homes for widows, the elderly and single parents, built to stand up to storms.' },
  { key: 'relief', name: 'Lata Humanitarian Aid for Families', type: 'project', pillar: 'basic_needs', village: 'Lata', province: 'Temotu', lat: -10.725, lng: 165.797, start: '2026-01-18', served: [20, 26, 30, 34], photo: 'att-ljwb4zstzg9itphhuqe4dti8oryu1wrvufcnx-loty8', desc: 'Help for widows, the elderly and families with disabilities, and aid during emergencies and disasters.' },
  { key: 'classes', name: 'Honiara Small Business Classes', type: 'project', pillar: 'job_creation', village: 'Honiara', province: 'Honiara (Capital Territory)', lat: -9.4333, lng: 159.95, start: '2025-09-15', served: [12, 16, 19, 22], photo: 'small-business-classes', desc: 'Classes on pricing, saving and simple record keeping for people starting or running a small business.' },
  { key: 'crew', name: 'Honiara Building Crew', type: 'business', pillar: 'job_creation', village: 'Honiara', province: 'Honiara (Capital Territory)', lat: -9.4312, lng: 159.9556, start: '2025-05-05', employees: [8, 9, 10, 12, 13, 14], revenue: [42000, 45500, 49000, 53000, 57500, 61000], photo: 'img-8953', desc: 'Builds tank stands, wash stations and bathrooms for SR&C projects and for paying customers, and trains new workers on the job.' },
  { key: 'blocks', name: 'Kukum Concrete Block Yard', type: 'business', pillar: 'job_creation', village: 'Kukum', province: 'Honiara (Capital Territory)', lat: -9.4375, lng: 159.9731, start: '2025-07-21', employees: [5, 5, 6, 7, 8, 9], revenue: [18000, 19500, 22000, 24500, 27000, 30000], photo: 'img-8968', desc: 'Makes concrete blocks for tank stands, sinks and house foundations, and sells them to local builders.' },
  { key: 'carpentry', name: 'Auki Carpentry Workshop', type: 'business', pillar: 'job_creation', village: 'Auki', province: 'Malaita', lat: -8.77, lng: 160.7, start: '2025-11-03', employees: [6, 7, 8, 9, 10, 11], revenue: [15000, 16500, 18500, 21000, 23500, 26000], photo: 'home-construction', desc: 'Cuts and assembles timber house frames, doors and school desks, employing young people from nearby villages.' },
];

// Pillar goals, drawn from the program areas in SR&C's company profile.
// (Job creation is not in the profile; its goals come from the project brief.)
const GOALS = {
  education: ['Pay tuition fees for children and youth from nursery to Form 7.', 'Supply uniforms, books and other school essentials to families in genuine need.', 'Mentor students and support access to higher education and vocational training.'],
  basic_needs: ['Repair and strengthen homes for widows, the elderly and single parents.', 'Supply water tanks, washing sinks and sanitation so every family has safe drinking water.', 'Extend aid during emergencies and disasters.'],
  job_creation: ['Teach small business skills so families can earn a steady income.', 'Start small businesses that hire from the community.', 'Bring each business to the point where it pays its own way.'],
};

// Board and leadership. Corey and Janis Lindley are real, and their bios are
// taken from the founders bio SR&C provided. The other three are placeholders.
const BOARD = [
  { name: 'Corey Lindley', title: 'Co-founder', photo: 'corey-and-janis-1',
    bio: 'Corey built his career scaling multiple billion-dollar businesses in the wellness industry, including Nu Skin Enterprises (NYSE: NUS) where he was CFO and doTERRA International where he served as both CFO and CEO.\n\nCorey and Janis have 8 children and 31 grandchildren, and they enjoy running, horse riding, golf, and spending time with their family.' },
  { name: 'Janis Lindley', title: 'Co-founder', photo: 'corey-and-janis-2',
    bio: 'Janis previously founded and supports several charities including Bridle Up Hope Mapleton, an equine therapy non-profit focused entity that blends the healing power of connecting with horses with the proven principles of The 7 Habits® to create life-changing experiences for girls and women.\n\nCorey and Janis have 8 children and 31 grandchildren, and they enjoy running, horse riding, golf, and spending time with their family.' },
  // TODO(team): Devin Lindley is a real board member. His biography has not been supplied yet,
  // so the page says so plainly instead of showing an invented one (v0.5).
  { name: 'Devin Lindley', title: 'Board member', bio: 'Placeholder: biography to be added.' },
  // TODO(team): two more board members are expected. Until their real details arrive they are
  // shown as clearly marked placeholders, never as invented people (v0.5).
  { name: 'Board member (placeholder)', title: 'Name and role to be added', bio: 'Placeholder: the team will add this person\'s name, role and biography.' },
  { name: 'Board member (placeholder 2)', title: 'Name and role to be added', bio: 'Placeholder: the team will add this person\'s name, role and biography.' },
];

// Current partners (Home page). The first two are real and named in SR&C's
// company profile; no logos yet. TODO(team): three more partners are expected.
// Until the team names them they are shown as clearly marked placeholders
// (v0.5), never as invented organizations. The demo inquiries still come from
// invented organizations, which are seen only in the admin site's demo data.
const PARTNERS = ['The Church of Jesus Christ of Latter-day Saints', 'The Lindley Family', 'Partner (placeholder 1)', 'Partner (placeholder 2)', 'Partner (placeholder 3)'];

// Invented stories that fit the real photos. Nobody is named.
const STORIES = [
  { key: 'story-tanks', project: 'tanks', days: 40, title: 'Clean water at the doorstep', photo: 'water-tank-3',
    note: 'The family used to carry water up from the stream every morning. The tank filled in the first week of rain. The mother says the girls get to school on time and nobody has been sick from the water since.',
    body: 'For years, fetching water shaped every morning in Visale. Mothers and daughters carried buckets up from the stream before the day could start.\n\nA rainwater tank and a washing sink beside the house changed that. **Safe water is now a few steps from the door.** One mother told our field staff that her girls arrive at school on time, and that no one in the family has been sick from the water since the tank filled.\n\nTwo neighbors have learned to clean the gutters and check the tap, so the tank keeps working.' },
  { key: 'story-homes', project: 'homes', days: 75, title: 'A safe, dry home before the rains', photo: 'att-o73ogpbnkwalml7cxyirgrehmrw4ha92c1igotfdaq8',
    note: 'Her old house leaned and the roof leaked on the children’s beds. The crew put up the new frame in a week. She stood in it and said she could already see where the door would go.',
    body: 'A widow in Kirakira had lived for years in a shelter of rusted iron sheets that leaned a little more after every storm.\n\nThe building crew raised a new timber frame on posts in a week, and neighbors helped carry the roofing. **Before the rains came, the family moved into a dry home with a door that locks.**\n\nShe told our field staff that for the first time she sleeps through a storm.' },
  { key: 'story-fees', project: 'fees', days: 110, title: 'Back in class with fees paid', photo: '6bf1319f1b35ef26910892b068e6ba71',
    note: 'Three children from one family had been sent home because the fees were not paid. With fees and uniforms covered they have not missed a day this term.',
    body: 'Three children from one Honiara family were sent home from school when the fees went unpaid. Their mother has no steady income.\n\nWith tuition and uniforms covered, **all three are back in class and have not missed a day this term.**\n\nA mentor now checks in with the family each month, and the oldest says she wants to be a teacher.' },
];

// ---------------------------------------------------------------- steps
async function clearDemoData() {
  // Order matters: children before the rows they point at.
  await knex('page_block').update({ photo_id: null, alt_text: null });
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
      add(`${p.key}-visit-${n}`, p, 'visit', days + i * 2, { people_served: n === 1 ? Math.round(p.served[2] / 3) : null, note: n === 0 ? 'Checked the work and spoke with the community leader. No problems reported.' : 'Follow-up visit. Work is on schedule.' }, 'approved', by)
    );
  });

  PROJECTS.filter((p) => p.type === 'business').forEach((p, i) => {
    const by = i === 0 ? 'field' : 'field2';
    // One business-metrics report a month for six months; the newest is still waiting for review.
    [155, 125, 95, 65, 35, 5].forEach((days, n) =>
      add(`${p.key}-metrics-${n}`, p, 'business_metrics', days + i, { employees: p.employees[n], hours: p.employees[n] * 152, monthly_revenue: p.revenue[n], note: n === 5 ? 'Sales up after two new orders.' : null }, n === 5 ? 'pending' : 'approved', by)
    );
  });

  const P = Object.fromEntries(PROJECTS.map((p) => [p.key, p]));
  // Story entries: the raw story from the field is in "note".
  STORIES.forEach((s) => add(s.key, P[s.project], 'story', s.days, { note: s.note }, 'approved', s.project === 'fees' ? 'field' : 'field2'));
  add('story-pending', P.classes, 'story', 3, { note: 'Three women from the first small business class have started selling cooked food at the market. One has already saved enough to buy a second pot.' }, 'pending', 'field');

  // The founders' visits, which carry the photos of Corey and Janis Lindley.
  add('founders-visit-tanks', P.tanks, 'visit', 120, { note: 'Corey and Janis Lindley visited the families who received tanks this year.' }, 'approved', 'field');
  add('founders-visit-relief', P.relief, 'visit', 118, { note: 'Corey and Janis Lindley met families in the village.' }, 'approved', 'field2');

  // Waiting for review, including the three-photo entry used to demo consent.
  add('pending-school', P.fees, 'people_served', 1, { people_served: 24, note: 'Uniforms handed out on Saturday. More children came than last month.', expected_photos: 3 }, 'pending', 'field');
  add('pending-tanks', P.tanks, 'visit', 2, { note: 'Tap on the second tank is dripping. Asked the family to keep a bucket under it until the crew comes.' }, 'pending', 'field2');
  add('pending-wash', P.wash, 'people_served', 4, { people_served: 18 }, 'pending', 'field2');
  add('pending-relief', P.relief, 'people_served', 2, { people_served: 12, note: 'Second delivery this month.' }, 'pending', 'field');
  // No GPS fix on this one: it still saves and syncs.
  const noGps = add('pending-homes', P.homes, 'visit', 6, { note: 'Roof finished on the third house.' }, 'pending', 'field2');
  noGps.latitude = null;
  noGps.longitude = null;

  // A possible duplicate: same project, date and type from two workers.
  const dupA = add('dup-a', P.mentoring, 'people_served', 8, { people_served: 29 }, 'pending', 'field');
  const dupB = add('dup-b', P.mentoring, 'people_served', 8, { people_served: 31, note: 'Counted at the end of the mentoring session.' }, 'pending', 'field2');
  dupB.possible_duplicate_of_id = dupA.id;

  // Rejected, with the reviewer's note.
  add('rejected-1', P.classes, 'people_served', 45, { people_served: 400, review_note: 'This number looks too high for one class. Please check and send a change request.' }, 'rejected', 'field');
  add('rejected-2', P.wash, 'visit', 60, { note: 'test', review_note: 'Test entry, not a real visit.' }, 'rejected', 'field2');
  add('rejected-3', P.crew, 'business_metrics', 20, { employees: 14, hours: 20, monthly_revenue: 61000, review_note: 'Duplicate of the monthly report already approved.' }, 'rejected', 'field');

  // Entries used by the edit-request examples.
  add('edit-pending', P.tanks, 'people_served', 15, { people_served: 150 }, 'approved', 'field');
  const conflict = add('edit-conflict', P.fees, 'visit', 18, { people_served: 18, note: 'Delivered exercise books.', version: 2 }, 'conflict', 'field');
  conflict.reviewed_by = null;
  conflict.reviewed_at = null;
  add('edit-merged', P.wash, 'people_served', 100, { people_served: 44, version: 2 }, 'approved', 'field2');

  await knex.batchInsert('field_entry', entries, 30);

  const pending = look.editStatus.pending;
  await knex('entry_edit_request').insert([
    { id: uid('req-pending'), entry_id: uid('edit-pending'), base_version: 1, people_served: 165, reason: 'I counted again. Fifteen more people use the second tank.', requested_by: users.field, requested_at: daysAgo(3), status_id: pending },
    { id: uid('req-conflict'), entry_id: uid('edit-conflict'), base_version: 1, people_served: 21, note: 'Delivered exercise books and pencils.', reason: 'Three more students arrived after I saved.', requested_by: users.field, requested_at: daysAgo(2), status_id: look.editStatus.conflict },
    { id: uid('req-merged'), entry_id: uid('edit-merged'), base_version: 1, people_served: 44, reason: 'Typed 40 by mistake.', requested_by: users.field2, requested_at: daysAgo(98), status_id: look.editStatus.merged, resolved_by: users.editor, resolved_at: daysAgo(97) },
    { id: uid('req-rejected'), entry_id: uid('fees-served-2'), base_version: 1, people_served: 610, reason: 'More students', requested_by: users.field, requested_at: daysAgo(70), status_id: look.editStatus.rejected, resolved_by: users.editor, resolved_at: daysAgo(69), resolution_note: 'The school only has 90 students. Please check the number.' },
  ]);
  return entries.length;
}

// The photos SR&C gave the team (see seed-data/photos.js), each attached to
// an approved demo entry so it appears with its project.
//
// Consent: the team assumes SR&C cleared these photos. To keep the app's
// consent rules honest, every photo that shows people still gets consent
// records: one for the adults and one for the children (with guardian
// consent), marked "consent on file, provided by SR&C". Nobody is given an
// invented name; only Corey and Janis Lindley are named.
async function seedRealPhotos(users) {
  const raw = await storage.get(PHOTO_MANIFEST_KEY);
  if (!raw) return null;
  const manifest = new Map(JSON.parse(raw.toString('utf8')).map((m) => [m.slug, m]));
  const consentDate = daysAgo(125, 2);
  const NOTE = 'consent on file, provided by SR&C';

  let count = 0;
  for (const p of REAL_PHOTOS) {
    const file = manifest.get(p.slug);
    if (!file) {
      console.warn(`  Photo "${p.slug}" is not in storage; run npm run photos:import again.`);
      continue;
    }
    const entryId = p.entry ? uid(p.entry) : null;
    await knex('photo').insert({
      id: photoId(p.slug),
      entry_id: entryId,
      source: entryId ? 'field' : 'staff',
      file_key: file.file_key,
      mime_type: 'image/jpeg',
      size_bytes: file.size_bytes,
      width: file.width,
      height: file.height,
      alt_text: p.alt,
      upload_status: 'uploaded',
      uploaded_by: users.editor,
      uploaded_at: consentDate,
    });
    count += 1;
    if (!entryId) continue; // staff photos (the office team) have no field entry to hold consent records

    const people = [];
    for (const name of p.named || []) {
      people.push({ id: uid(`p-${p.slug}-${name}`), entry_id: entryId, full_name: name, is_child: false, guardian_name: null, consent_given_at: consentDate });
    }
    if (p.adults) people.push({ id: uid(`p-${p.slug}-adults`), entry_id: entryId, full_name: `Adults in "${p.label}" (${NOTE})`.slice(0, 100), is_child: false, guardian_name: null, consent_given_at: consentDate });
    if (p.children) people.push({ id: uid(`p-${p.slug}-children`), entry_id: entryId, full_name: `Children in "${p.label}"`.slice(0, 100), is_child: true, guardian_name: `Parents or guardians (${NOTE})`, consent_given_at: consentDate });
    if (people.length) {
      await knex('entry_person').insert(people);
      await knex('photo_person').insert(people.map((person) => ({ photo_id: photoId(p.slug), person_id: person.id })));
    }
  }
  return count;
}

// Placeholder pictures and invented people for the entries that are still
// waiting for review. These drive the consent examples in the admin site
// (one adult with consent, one child with guardian consent, one person with
// no consent recorded), so they deliberately do not use real photos.
async function seedPendingPhotos(users, haveRealPhotos) {
  const person = (key, entryKey, name, opts = {}) => ({
    id: uid(key),
    entry_id: uid(entryKey),
    full_name: name,
    is_child: Boolean(opts.child),
    guardian_name: opts.guardian || null,
    consent_given_at: opts.noConsent ? null : daysAgo(opts.days || 30, 2),
  });

  await knex('entry_person').insert([
    person('p-school-1', 'pending-school', 'Selina Bako', { days: 1 }),
    person('p-school-2', 'pending-school', 'Tome Bako', { child: true, guardian: 'Selina Bako', days: 1 }),
    person('p-school-3', 'pending-school', 'David Luma', { noConsent: true }),
    person('p-classes-1', 'story-pending', 'Hellen Polo', { days: 3 }),
  ]);

  // [photo key, entry key, caption, uploader, hue, people shown]
  const photos = [
    ['ph-school-1', 'pending-school', 'Uniform day, Honiara', 'field', 200, ['p-school-1']],
    ['ph-school-2', 'pending-school', 'Student with a new uniform', 'field', 215, ['p-school-2']],
    ['ph-school-3', 'pending-school', 'Volunteer mentor', 'field', 230, ['p-school-3']],
    ['ph-classes-1', 'story-pending', 'Selling at the market', 'field', 20, ['p-classes-1']],
  ];
  // Without the imported photos, give every project and story a placeholder so pages are not empty.
  if (!haveRealPhotos) {
    PROJECTS.forEach((p, i) => photos.push([`real-${p.photo}`, p.type === 'business' ? `${p.key}-metrics-4` : `${p.key}-served-3`, p.name, 'field', (i * 36) % 360, []]));
    STORIES.forEach((s, i) => photos.push([`real-${s.photo}`, s.key, s.title, 'field2', 180 + i * 50, []]));
  }
  for (const [key, entryKey, caption, by, hue, people] of photos) {
    await images.storePhoto({ buffer: await demoImage(caption, hue), id: uid(key), entryId: uid(entryKey), source: 'field', uploadedBy: users[by], altText: caption });
    if (people.length) await knex('photo_person').insert(people.map((p) => ({ photo_id: uid(key), person_id: uid(p) })));
  }
  return photos.length;
}

// Sets a photo column only when that photo row exists (it may not, when the
// real photos were not imported).
async function existingPhoto(slug) {
  if (!slug) return null;
  const row = await knex('photo').where({ id: photoId(slug) }).first('id', 'alt_text');
  return row || null;
}

async function seedStories(users) {
  let first = true;
  for (const s of STORIES) {
    const photo = await existingPhoto(s.photo);
    await knex('story').insert({
      title: s.title,
      slug: slugify(s.title),
      body: s.body,
      source_entry_id: uid(s.key),
      photo_id: photo ? photo.id : null,
      is_featured: first,
      published_at: daysAgo(s.days - 4),
      created_by: users.editor,
    });
    first = false;
  }
}

async function seedSiteContent(look, users, projects) {
  for (const [pillar, goals] of Object.entries(GOALS)) {
    await knex('pillar_goal').insert(goals.map((goal_text, i) => ({ pillar_id: look.pillar[pillar], goal_text, sort_order: i + 1 })));
  }

  let order = 1;
  for (const member of BOARD) {
    const photo = await existingPhoto(member.photo);
    await knex('board_member').insert({ full_name: member.name, title: member.title, bio: member.bio, photo_id: photo ? photo.id : null, sort_order: order });
    order += 1;
  }

  // One primary photo per project and business.
  for (const p of PROJECTS) {
    const photo = await existingPhoto(p.photo);
    if (photo) await knex('project').where({ id: projects[p.key] }).update({ photo_id: photo.id });
  }

  const docs = [
    ['Annual report 2025', 'annual_report', 2025],
    ['Use of Funds 2025', 'where_money_goes', 2025],
    ['Constitution and bylaws', 'governance', 2025],
    ['Financial statements 2025', 'financial_statements', 2025],
  ];
  for (const [title, type, year] of docs) {
    const fileKey = `documents/demo-${slugify(title)}.pdf`;
    await storage.save(fileKey, demoPdf(title), 'application/pdf');
    await knex('document').insert({ title, document_type_id: look.documentType[type], year, file_key: fileKey, published_at: daysAgo(90), uploaded_by: users.admin });
  }

  // Page text. Mission, vision, core values and the tagline are word for word
  // from SR&C's company profile (spelling changed to American English, for
  // example "centered"); the history is from the founders bio. Staff can edit
  // all of it in Site Management.
  const blocks = {
    home: {
      tagline: 'Rising Together, Caring Forever',
      hero_headline: 'Uplifting families in the Solomon Islands.',
      hero_intro: 'Solomon Rise & Care Association serves vulnerable families and communities through education, basic human needs and job creation.',
    },
    about: {
      intro: 'Rising Together, Caring Forever. Solomon Rise & Care Association serves vulnerable families and communities in the Solomon Islands.',
      mission:
        'Solomon Rise & Care Association exists to serve vulnerable families and communities through:\n\n' +
        '- Educational support from nursery to Form 7, ensuring every child has the chance to learn and grow.\n' +
        '- Housing repair and improvement, transforming shelters into safe and dignified homes.\n' +
        '- Clean water initiatives, providing tanks, sinks, and sanitation facilities for healthier living.\n' +
        '- Humanitarian aid, extending assistance in partnership with The Church of Jesus Christ of Latter-day Saints and charitable donors.\n\n' +
        'Our mission is guided by gospel principles, humility, and a commitment to sustainable change, one family at a time.',
      vision: 'To uplift families in the Solomon Islands by bridging the gap between need and opportunity, empowering lives of dignity, faith, and self-reliance.',
      values:
        '- **Faith in Action:** Every effort is rooted in gospel-centered service.\n' +
        '- **Compassion:** We listen with empathy and act with respect.\n' +
        '- **Integrity:** Honesty and accountability guide all decisions.\n' +
        '- **Self-Reliance:** We build capacity for families to sustain their own progress.\n' +
        '- **Family-Centered Support:** Strong families are the foundation of strong communities.',
      history:
        'Corey and Janis Lindley have spent decades helping families around the world build lives of dignity and self-reliance. Together, and with support of local Solomon Islander citizens, they founded and continue to fund Solomon Rise & Care Association (SR&C) to solve the complex set of humanitarian issues they observed while living in the Solomon Islands on an 18-month mission for the Church of Jesus Christ of Latter-day Saints.\n\n' +
        'They love the people in the Solomon Islands and know that God loves them too. They feel a deep sense of stewardship over the resources that God has blessed them with and are committed to using a portion of those resources to help uplift communities in the Solomon Islands.',
      // TODO(team): US tax-deductibility status is unknown, so the page says nothing about it. Add it here once SR&C confirms.
      legal_status: 'Registered under the Charitable Trusts Act, Solomon Islands (CT 134 of 2026).\n\nPO Box 739, Honiara, Solomon Islands.',
    },
    'focus-education': { intro: 'Tuition fees, uniforms, books and mentoring for children and youth from nursery to Form 7.' },
    'focus-basic-needs': { intro: 'Housing repair, clean water and sanitation, and humanitarian aid for vulnerable families.' },
    'focus-job-creation': { intro: 'Small business classes, and small businesses that hire community members so they learn to hold a job before running their own.' },
    // TODO(team): no named contact person yet. The person_* values are a marked
    // placeholder (v0.7); replace them in Site Management > Contact > Contact person.
    contact: {
      person_name: 'Name to come',
      person_role: 'Office Manager',
      person_email: 'solomonriseandcare@gmail.com',
      person_phone: '',
      intro: 'Email is the best way to reach us. Someone from the SR&C office reads every message.',
      contact_name: 'SR&C Office',
      contact_role: 'Solomon Rise & Care Association',
      contact_email: 'solomonriseandcare@gmail.com',
      contact_phone_1: '+677 715 0132',
      contact_phone_2: '+677 756 6868',
      contact_address: 'PO Box 739, Honiara, Solomon Islands',
    },
  };
  for (const [slug, values] of Object.entries(blocks)) {
    const page = await knex('page').where({ slug }).first('id');
    for (const [block_key, text_value] of Object.entries(values)) {
      await knex('page_block').where({ page_id: page.id, block_key }).update({ text_value });
    }
  }

  // Page photos: [page, block, photo].
  const pagePhotos = [
    ['home', 'hero_photo', 'corey-and-janis-2'],
    ['about', 'history_photo', 'corey-and-janis-1'],
    ['focus-education', 'pillar_photo', 'education-1'],
    ['focus-basic-needs', 'pillar_photo', 'water-tank-2'],
    ['focus-job-creation', 'pillar_photo', 'small-business-classes'],
  ];
  for (const [slug, block_key, photoSlug] of pagePhotos) {
    const photo = await existingPhoto(photoSlug);
    if (!photo) continue;
    const page = await knex('page').where({ slug }).first('id');
    await knex('page_block').where({ page_id: page.id, block_key }).update({ photo_id: photo.id, alt_text: photo.alt_text });
  }
}

async function seedCrm(look, users) {
  const orgIds = {};
  // Partners first, in the order they appear on the Home page.
  for (const [i, name] of PARTNERS.entries()) {
    const [org] = await knex('organization').insert({ name, is_public_partner: true, partner_sort_order: i + 1 }).returning('id');
    orgIds[name] = org.id;
  }
  const regions = await knex('region').select('*');
  const regionId = (i) => {
    const row = i.region ? regions.find((r) => r.state_province === i.region) : regions.find((r) => r.country === (i.country || 'Other') && !r.state_province);
    return row ? row.id : null;
  };

  let count = 0;
  for (const i of INQUIRIES) {
    if (i.org && !orgIds[i.org]) {
      const [org] = await knex('organization').insert({ name: i.org }).returning('id');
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
          source_page: i.type === 'question' ? '/contact' : i.type === 'university' ? '/get-involved?type=university' : i.type === 'donor' ? '/get-involved?type=donor' : '/get-involved',
          contact_consent_at: when,
          submitted_at: when,
          is_spam: Boolean(i.spam),
          first_response_at: firstResponse,
        })
        .returning('id');
      if (i.pillars.length) await knex('inquiry_pillar').insert(i.pillars.map((p) => ({ inquiry_id: inq.id, pillar_id: look.pillar[p] })));
      if (i.support.length) await knex('inquiry_support_type').insert(i.support.map((s) => ({ inquiry_id: inq.id, support_type_id: look.supportType[s] })));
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
      await addInquiry(daysAgo(120), 'Do you have classes for people who want to start a small shop? I already sell a little from home.', daysAgo(119));
      await addInquiry(daysAgo(64), 'Thank you for your reply. When does the next small business class in Honiara start?', daysAgo(62));
    }
  }

  // Usual owners per inquiry type (the fallback when AI triage suggests nobody).
  await knex('inquiry_type').whereIn('code', ['donor', 'university', 'volunteer_mentor', 'question']).update({ default_owner_user_id: users.editor });
  await knex('inquiry_type').whereIn('code', ['funder', 'business']).update({ default_owner_user_id: users.admin });
  return count;
}

async function seedUniversity(look, users) {
  const problems = await knex('open_problem')
    .insert([
      { title: 'Phone-friendly bookkeeping for the Honiara Building Crew', pillar_id: look.pillar.job_creation, description: 'The building crew records jobs, materials and wages in a paper notebook. We need a simple way to record daily costs and payments on a low-cost Android phone that works without signal, and a monthly summary the manager can understand at a glance.', skills_needed: 'Information systems, accounting', total_funding: 3000, problem_status_id: look.problemStatus.open, posted_at: daysAgo(40), created_by: users.editor },
      { title: 'Pijin reading materials for primary students', pillar_id: look.pillar.education, description: 'Students we mentor in Malaita have few books at home. We need twenty short readers in Solomon Islands Pijin and English on everyday topics such as health, money and family, printable in black and white.', skills_needed: 'Education, linguistics, graphic design', total_funding: 1500, problem_status_id: look.problemStatus.open, posted_at: daysAgo(25), created_by: users.editor },
      { title: 'Water tank and tap maintenance guide', pillar_id: look.pillar.basic_needs, description: 'Families need a picture-based guide for cleaning gutters, checking taps and repairing small leaks on rainwater tanks, printable in one color.', skills_needed: 'Engineering, technical writing', total_funding: 1000, problem_status_id: look.problemStatus.draft, posted_at: null, created_by: users.editor },
    ])
    .returning('id');

  const ortiz = await knex('contact').where({ email: 'sortiz@wasatchstate.example' }).first('id');
  const james = await knex('contact').whereRaw("email like 'jfaasavalu%'").first('id');
  const apps = await knex('application')
    .insert([
      { problem_id: problems[0].id, contact_id: ortiz.id, team_name: 'Wasatch Ledger Team', university: 'Wasatch State University', program: 'MIS capstone', team_size: 4, proposal: 'We will build an offline-first web app for daily costs and payments, test it with the crew manager over video in weeks 4 and 8, and hand over a printed guide. Two of us have built offline apps before.', submitted_at: daysAgo(30), application_status_id: look.applicationStatus.approved, report_token_hash: accounts.hash('demo-progress-report-token') },
      { problem_id: problems[1].id, contact_id: james.id, team_name: 'Pacific Readers', university: 'Brigham Pacific College', program: 'Pacific Studies', team_size: 6, proposal: 'Six students, two of whom speak Pijin, will write and illustrate twenty readers and test them with students in Auki by video.', submitted_at: daysAgo(10), application_status_id: look.applicationStatus.under_review },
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
      { application_id: apps[0].id, title: 'Requirements agreed with the crew manager', due_date: dateOnly(daysAgo(10)), amount: 500, released_at: daysAgo(6), released_by: users.admin },
      { application_id: apps[0].id, title: 'Working prototype tested on a phone', due_date: dateOnly(daysAgo(-30)), amount: 1500 },
      { application_id: apps[0].id, title: 'Final hand-over and training guide', due_date: dateOnly(daysAgo(-90)), amount: 1000 },
    ])
    .returning('id');
  await knex('progress_report').insert([
    { milestone_id: milestones[0].id, summary: 'Two video calls held with the manager. Agreed on five screens and the monthly summary layout. Requirements document attached.', submitted_at: daysAgo(9), accepted_by: users.editor, accepted_at: daysAgo(7) },
    { milestone_id: milestones[1].id, summary: 'Prototype records costs and payments offline and syncs when signal returns. Tested on a low-cost Android phone. Materials tracking still to do.', submitted_at: daysAgo(1) },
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
    ...['fees', 'tanks', 'crew', 'classes'].map((k) => ({ user_id: users.field, project_id: projects[k] })),
    ...['mentoring', 'wash', 'homes', 'blocks', 'carpentry'].map((k) => ({ user_id: users.field2, project_id: projects[k] })),
  ]);
  const entryCount = await seedEntries(look, users, projects);
  const realCount = await seedRealPhotos(users);
  if (realCount === null) console.warn('  SR&C photos are not in storage, so placeholder pictures were used. Run "npm run photos:import", then seed again.');
  const pendingCount = await seedPendingPhotos(users, realCount !== null);
  await seedStories(users);
  await seedSiteContent(look, users, projects);
  const inquiryCount = await seedCrm(look, users);
  await seedUniversity(look, users);

  console.log(`Done: ${PROJECTS.length} projects, ${entryCount} field entries, ${(realCount || 0) + pendingCount} photos (${realCount || 0} from SR&C), ${STORIES.length} stories, ${inquiryCount} inquiries.`);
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
