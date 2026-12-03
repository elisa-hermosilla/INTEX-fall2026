// v0.7: an empty field is never printed as "null".
//
// The field app showed "null, Guadalcanal" for a project with no village,
// because the place was built by joining two values. This test empties every
// optional field it can in the (throwaway) database and then reads the pages
// that show those records, on the public site, the admin site and in the
// field app. Nowhere may the words "null", "undefined", "NaN" or "Invalid
// Date" appear, and no line may start with a stray comma or hold two in a row
// (", Guadalcanal" is the same bug without the word).

const t = require('./lib')(__filename);
const phone = require('./phone');

// What is wrong with a piece of visible text, or '' when it is clean.
function problem(text) {
  const word = /\b(null|undefined|NaN)\b|Invalid Date|\[object Object\]/.exec(text);
  if (word) return `"${word[0]}" in "${text.trim().slice(0, 80)}"`;
  if (/,\s*,/.test(text)) return `two commas in "${text.trim().slice(0, 80)}"`;
  return '';
}

// The visible text of an HTML page, piece by piece (one per element), plus
// the links and form values, where "null" would be just as wrong.
function findings(html) {
  const body = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  const found = [];
  for (const piece of body.split(/<[^>]*>/)) {
    const p = problem(piece.replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&amp;/g, '&'));
    if (p) found.push(p);
  }
  // A comma that opens a line: right after an icon or at the start of a
  // paragraph, cell or list item (", Guadalcanal"). A comma after a link or
  // other words inside the sentence ("<a>Project</a>, Aug 15") is correct.
  for (const m of body.matchAll(/(?:<\/svg>|<(?:p|td|th|dd|dt|li|div|h[1-6])\b[^>]*>)\s*(,\s*[^<]{0,60})/g)) found.push(`stray comma in "${m[1].trim()}"`);
  for (const m of body.matchAll(/\b(href|src|value|alt|title|aria-label|placeholder)="([^"]*)"/g)) {
    if (/^(null|undefined|NaN)$/.test(m[2]) || /\/(null|undefined|NaN)(\/|\?|$)/.test(m[2]) || /=(null|undefined|NaN)(&|$)/.test(m[2])) found.push(`${m[1]}="${m[2].slice(0, 80)}"`);
  }
  return found;
}

t.run(async ({ client, signIn, sql, launch, base, helpers }) => {
  // ------------------------------------------------------------------ empty every optional field
  await sql(`update core.project set village = null, start_date = null`);
  // One project and one business also lose their description and their place on the map.
  const lone = await sql(`update core.project set description = null, latitude = null, longitude = null where id in (
    (select p.id from core.project p join core.project_type t on t.id = p.project_type_id where t.code = 'project' and p.is_active order by p.id limit 1),
    (select p.id from core.project p join core.project_type t on t.id = p.project_type_id where t.code = 'business' and p.is_active order by p.id limit 1)) returning id, slug`);
  await sql(`update crm.contact set phone = null, job_title = null, organization_id = null, region_id = null, owner_user_id = null`);
  await sql(`update crm.inquiry set giving_range_id = null, likely_value_id = null`);
  await sql(`delete from crm.inquiry_pillar`);
  await sql(`delete from crm.inquiry_support_type`);
  await sql(`update field.field_entry set latitude = null, longitude = null, review_note = null`);
  await sql(`update field.field_entry set note = null where entry_type_id in (select id from field.entry_type where code in ('people_served', 'business_metrics'))`);
  await sql(`update core.staff_user set last_active_at = null, last_synced_at = null`);
  await sql(`update cms.board_member set bio = null`).catch(() => {});

  const first = async (query) => ((await sql(query))[0] || {});
  const ids = {
    inquiry: (await first(`select id from crm.inquiry order by id limit 1`)).id,
    contact: (await first(`select id from crm.contact order by id limit 1`)).id,
    entry: (await first(`select e.id from field.field_entry e order by e.synced_at limit 1`)).id,
    entryNoNote: (await first(`select e.id from field.field_entry e where e.note is null limit 1`)).id,
    project: lone[0].id,
    user: (await first(`select id from core.staff_user where email = 'field.demo@example.org'`)).id,
    business: (await first(`select p.slug from core.project p join core.project_type t on t.id = p.project_type_id where t.code = 'business' and p.is_active and p.latitude is not null order by p.id limit 1`)).slug,
    businessBare: (await first(`select p.slug from core.project p join core.project_type t on t.id = p.project_type_id where t.code = 'business' and p.is_active and p.latitude is null order by p.id limit 1`)).slug,
    pin: (await first(`select p.id from core.project p where p.is_active and p.latitude is not null order by p.id limit 1`)).id,
    story: (await first(`select slug from report.v_public_story limit 1`)).slug,
  };

  // ------------------------------------------------------------------ public site
  const visitor = client();
  const publicPages = ['/', '/about', '/projects', '/projects?tab=businesses', '/pillars/education', '/pillars/basic-human-needs', '/pillars/job-creation', '/impact', '/stories', '/contact', '/get-involved', '/documents', '/university-projects',
    ids.business && `/businesses/${ids.business}`, ids.businessBare && `/businesses/${ids.businessBare}`, ids.story && `/stories/${ids.story}`].filter(Boolean);
  for (const path of publicPages) {
    const res = await visitor.get(path);
    const found = res.status === 200 ? findings(res.text) : [`status ${res.status}`];
    t.check(`public ${path} prints no "null" and no stray comma`, found.length === 0, found.slice(0, 3).join(' | '));
  }
  // The map's pin pop-up is JSON read by the page.
  const pin = await visitor.get(`/impact/pin/${ids.pin}`);
  const pinData = pin.status === 200 ? JSON.parse(pin.text) : {};
  const pinFound = Object.entries(pinData).filter(([, v]) => typeof v === 'string').map(([k, v]) => (problem(v.replace(/<[^>]*>/g, ' ')) ? `${k}: ${problem(v.replace(/<[^>]*>/g, ' '))}` : '')).filter(Boolean);
  t.check('the map pin pop-up prints no "null"; its place is the province alone', pin.status === 200 && pinFound.length === 0 && pinData.place && !pinData.place.includes(','), `${pin.status} ${pinFound.join(' | ')} place=${pinData.place}`);
  const projectsPage = (await visitor.get('/projects')).text;
  t.check('a project card with no village shows the province with no comma before it', /<p class="meta"><svg[\s\S]*?<\/svg> [^<,]+<\/p>/.test(projectsPage) && !/<p class="meta"><svg[\s\S]*?<\/svg> ,/.test(projectsPage));

  // ------------------------------------------------------------------ admin site
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const adminPages = ['/admin', '/admin/inquiries?tab=all', '/admin/inquiries?tab=unassigned', `/admin/inquiries/${ids.inquiry}`, '/admin/contacts', `/admin/contacts/${ids.contact}`,
    '/admin/entries', '/admin/entries?tab=approved', `/admin/entries/${ids.entry}`, ids.entryNoNote && `/admin/entries/${ids.entryNoNote}`,
    '/admin/projects', '/admin/projects?tab=businesses', `/admin/projects/${ids.project}`, '/admin/users', `/admin/users/${ids.user}`,
    '/admin/stories', '/admin/stories/consent', '/admin/updates', '/admin/university', '/admin/site', '/admin/audit', '/admin/data'].filter(Boolean);
  for (const path of adminPages) {
    const res = await admin.get(path);
    const found = res.status === 200 ? findings(res.text) : [`status ${res.status}`];
    t.check(`admin ${path} prints no "null" and no stray comma`, found.length === 0, found.slice(0, 3).join(' | '));
  }

  // ------------------------------------------------------------------ field app (it draws its screens in the browser)
  const browser = await launch();
  const { context, page } = await phone.open(browser, base, helpers, 'field.demo@example.org');
  const screenProblems = async () => page.evaluate(() => {
    const bad = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || el.closest('script, style, template') || !el.getClientRects().length) continue;
      const text = n.nodeValue;
      if (/\b(null|undefined|NaN)\b|Invalid Date|\[object Object\]/.test(text) || /^\s*,\s*\S/.test(text) || /,\s*,/.test(text)) bad.push(text.trim().slice(0, 80));
    }
    for (const el of document.querySelectorAll('input, select, textarea, a')) {
      const v = el.value !== undefined && el.tagName !== 'A' ? el.value : el.getAttribute('href');
      if (el.getClientRects().length && /^(null|undefined|NaN)$|\/(null|undefined|NaN)$/.test(String(v))) bad.push(`${el.tagName} ${v}`);
    }
    return bad;
  });
  const visit = async (hash, label, ready) => {
    await page.evaluate((h) => { location.hash = h; }, hash);
    await page.waitForSelector(ready, { timeout: 15000 });
    await page.waitForTimeout(250);
    const bad = await screenProblems();
    t.check(`field app ${label} prints no "null" and no stray comma`, bad.length === 0, bad.slice(0, 3).join(' | '));
  };
  const home = await screenProblems();
  t.check('field app Home prints no "null" and no stray comma', home.length === 0, home.slice(0, 3).join(' | '));
  const places = await page.evaluate(() => [...document.querySelectorAll('#screen [data-slot="meta"]')].map((el) => el.textContent.trim()).filter(Boolean));
  t.check('...each project on Home shows its province alone when it has no village', places.length > 0 && places.every((p) => p && !p.includes(',') && !/null/.test(p)), places.slice(0, 3).join(' | '));
  const projectId = await page.evaluate(() => (document.querySelector('#screen a[href^="#/project/"]') || { hash: '' }).hash.replace('#/project/', ''));
  await visit(`#/project/${projectId}`, 'project screen', '#screen [data-slot="place"]');
  const place = await page.evaluate(() => document.querySelector('#screen [data-slot="place"]').textContent.trim());
  t.check('...and the project screen too', place.length > 0 && !place.includes(',') && !/null/.test(place), place);
  await visit(`#/start/${projectId}`, 'new entry, step 1', '#screen form, #screen [data-step]');
  await visit('#/entries', 'My entries', '#screen h1');
  await visit('#/settings', 'Settings', '#screen h1');
  await context.close();
  await browser.close();
});
