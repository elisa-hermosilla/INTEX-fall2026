// v0.7: three small page changes.
//
//   Contact   a named contact person, edited in Site Management (draft,
//             publish, history), left out when no name is saved
//   Home      one "Stats last updated on MM/DD/YYYY" line under the four
//             numbers; left out when nothing is approved
//   Dashboard the "AI Triage Accuracy" card, admins only

const t = require('./lib')(__filename);

const unescape = (s) => String(s).replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');

// WCAG contrast ratio of two rgb() colors.
function contrast(a, b) {
  const lum = (c) => {
    const [r, g, bl] = c.match(/\d+/g).slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

t.run(async ({ client, signIn, sql, launch, base }) => {
  const { fmtDateNumeric } = require('../../src/view-helpers');
  const admin = client();
  const editor = client();
  const viewer = client();
  await signIn(admin, 'admin.demo@example.org');
  await signIn(editor, 'editor.demo@example.org');
  await signIn(viewer, 'viewer.demo@example.org');
  const field = (html, name) => {
    const m = html.match(new RegExp(`name="${name}" value="([^"]*)"`));
    return m ? unescape(m[1]) : '';
  };
  const open = async (c, path) => {
    const res = await c.get(path);
    return { status: res.status, text: res.text, csrf: field(res.text, '_csrf'), version: field(res.text, '_version') };
  };

  // ------------------------------------------------------------------ Contact person
  const contactId = (await sql(`select id from cms.page where slug = 'contact'`))[0].id;
  let pub = (await client().get('/contact')).text;
  t.check('the Contact page shows the contact person block with the placeholder', pub.includes('data-contact-person') && pub.includes('Name to come') && pub.includes('Office Manager'));
  t.check('...and still the office details and the quick message form', pub.includes('SR&amp;C Office') && pub.includes('Send a quick message'));
  t.check('the placeholder has no phone line of its own', (pub.split('data-contact-person')[1].split('<hr>')[0].match(/href="tel:/g) || []).length === 0);

  const path = `/admin/site/page/${contactId}/person`;
  const form = await open(admin, path);
  t.check('Site Management has a Contact person section with the four fields', form.status === 200 && ['f_person_name', 'f_person_role', 'f_person_email', 'f_person_phone'].every((n) => form.text.includes(`name="${n}"`)), String(form.status));
  const asViewer = await viewer.post(`${path}/draft`, { _csrf: (await open(viewer, '/admin')).csrf, f_person_name: 'X' });
  t.check('a viewer cannot save it', asViewer.status >= 400, String(asViewer.status));
  const values = (over = {}) => ({ _csrf: form.csrf, _version: form.version, f_person_name: 'Mere Taukei', f_person_role: 'Office Manager', f_person_email: 'mere@srca.example', f_person_phone: '+677 700 4321', ...over });
  const badEmail = await admin.post(`${path}/draft`, values({ f_person_email: 'mere at srca' }));
  t.check('an email written in words is refused', badEmail.status === 400 && badEmail.text.includes('address that can receive mail'), String(badEmail.status));
  const badPhone = await admin.post(`${path}/draft`, values({ f_person_phone: 'ask at the office' }));
  t.check('a phone written in words is refused', badPhone.status === 400 && badPhone.text.includes('as a phone number'), String(badPhone.status));
  const saved = await admin.post(`${path}/draft`, values());
  t.check('valid details are saved as a draft', saved.status === 302, String(saved.status));
  pub = (await client().get('/contact')).text;
  t.check('a draft does not change the public page', pub.includes('Name to come') && !pub.includes('Mere Taukei'));
  const published = await admin.post(`/admin/site/page/${contactId}/publish-draft`, { _csrf: form.csrf, confirm: '1' });
  pub = (await client().get('/contact')).text;
  t.check('publishing shows the person: name, role, email link and phone link', pub.includes('Mere Taukei') && pub.includes('href="mailto:mere@srca.example"') && pub.includes('href="tel:+6777004321"'), String(published.status));
  t.check('the footer still shows the office, not the person', !(await client().get('/')).text.includes('mere@srca.example'));
  const versions = await sql(`select status from cms.content_version where content_type = 'page' and record_id = ? order by version_no`, [contactId]);
  t.check('the change is in the version history', versions.some((v) => v.status === 'published'), JSON.stringify(versions));

  // No phone: the phone line goes. No name: the whole block goes.
  const f2 = await open(admin, path);
  await admin.post(`${path}/draft`, { _csrf: f2.csrf, _version: f2.version, f_person_name: 'Mere Taukei', f_person_role: 'Office Manager', f_person_email: 'mere@srca.example', f_person_phone: '' });
  await admin.post(`/admin/site/page/${contactId}/publish-draft`, { _csrf: f2.csrf, confirm: '1' });
  pub = (await client().get('/contact')).text;
  t.check('an empty phone hides the phone line', pub.includes('Mere Taukei') && !pub.includes('tel:+6777004321'));
  const f3 = await open(admin, path);
  await admin.post(`${path}/draft`, { _csrf: f3.csrf, _version: f3.version, f_person_name: '', f_person_role: '', f_person_email: '', f_person_phone: '' });
  await admin.post(`/admin/site/page/${contactId}/publish-draft`, { _csrf: f3.csrf, confirm: '1' });
  pub = (await client().get('/contact')).text;
  t.check('an empty name leaves the block out; the office details stay', !pub.includes('data-contact-person') && pub.includes('SR&amp;C Office'));

  // ------------------------------------------------------------------ Home: stats last updated
  const asOf = (await sql(`select as_of from report.v_headline_results`))[0].as_of;
  const home = (await client().get('/')).text;
  const line = (home.match(/data-results-updated>([^<]*)</) || [])[1];
  t.check('Home shows one "Stats last updated on MM/DD/YYYY" line', /^Stats last updated on \d{2}\/\d{2}\/\d{4}$/.test(line || ''), String(line));
  t.check('...with the latest approval date of the approved entries', line === `Stats last updated on ${fmtDateNumeric(asOf)}`, `${line} / ${fmtDateNumeric(asOf)}`);
  t.check('...once, not on each number', (home.match(/last updated/gi) || []).length === 1);

  const browser = await launch();
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
  await page.goto(`${base}/#results`);
  const look = await page.evaluate(() => {
    const el = document.querySelector('[data-results-updated]');
    const band = document.querySelector('#results');
    const r = el.getBoundingClientRect();
    const c = band.querySelector('.container');
    const inner = c.getBoundingClientRect().right - parseFloat(getComputedStyle(c).paddingRight);
    const last = band.querySelector('.results').getBoundingClientRect();
    return { color: getComputedStyle(el).color, bg: getComputedStyle(band).backgroundColor, size: parseFloat(getComputedStyle(el).fontSize), right: Math.round(inner - r.right), below: r.top >= last.bottom };
  });
  t.check('the line is small and passes AA contrast on the teal band', look.size >= 12 && look.size < 16 && contrast(look.color, look.bg) >= 4.5, `${look.size}px ${contrast(look.color, look.bg).toFixed(2)}:1`);
  t.check('...and sits in the bottom-right corner of the section', Math.abs(look.right) <= 2 && look.below, JSON.stringify(look));
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`${base}/#results`);
  const small = await page.evaluate(() => {
    const el = document.querySelector('[data-results-updated]');
    const r = el.getBoundingClientRect();
    const last = document.querySelector('#results .results').getBoundingClientRect();
    return { below: r.top >= last.bottom, align: getComputedStyle(el).textAlign, wide: document.documentElement.scrollWidth > innerWidth + 1, inView: r.right <= innerWidth };
  });
  t.check('on a phone it sits under the numbers, aligned right, with no sideways scroll', small.below && small.align === 'right' && !small.wide && small.inView, JSON.stringify(small));
  await browser.close();

  // ------------------------------------------------------------------ AI Triage Accuracy card
  // Start from nothing reviewed, then make known rows by hand.
  const adminId = (await sql(`select id from core.staff_user where email = 'admin.demo@example.org'`))[0].id;
  await sql(`delete from crm.ai_triage`);
  // The demo data has no triage rows (the seed does not call the AI), so 12 are made here: a suggestion each, nothing reviewed.
  await sql(
    `insert into crm.ai_triage (inquiry_id, suggested_inquiry_type_id, suggested_pillar_id, suggested_is_spam, suggested_owner_user_id)
     select i.id, i.inquiry_type_id, (select min(id) from core.pillar), false, ? from crm.inquiry i order by i.id limit 12`,
    [adminId],
  );
  const rows = await sql(`select id from crm.ai_triage order by id limit 12`);
  t.check('the demo data has at least 12 triaged inquiries', rows.length === 12, String(rows.length));
  let dash = (await admin.get('/admin')).text;
  t.check('the admin dashboard has the AI Triage Accuracy card', dash.includes('data-ai-accuracy') && dash.includes('AI Triage Accuracy'));
  t.check('with nothing reviewed it says "Not enough reviewed inquiries yet."', (dash.split('data-ai-accuracy')[1] || '').includes('Not enough reviewed inquiries yet.') && !dash.includes('data-accuracy="type"'));
  t.check('an editor does not see the card', !(await editor.get('/admin')).text.includes('data-ai-accuracy'));
  t.check('a viewer does not see the card', !(await viewer.get('/admin')).text.includes('data-ai-accuracy'));

  // review(id, { field: true }) reviews one row; a named field gets a final value that differs from the suggestion.
  const other = {
    type: `(select id from crm.inquiry_type where id is distinct from t.suggested_inquiry_type_id order by id limit 1)`,
    pillar: `(select id from core.pillar where id is distinct from t.suggested_pillar_id order by id limit 1)`,
    owner: `(select id from core.staff_user where id is distinct from t.suggested_owner_user_id order by id limit 1)`,
  };
  const review = (id, wrong = {}, when = `now() - interval '1 day'`) => sql(
    `update crm.ai_triage t set decision = ?, decided_by = ?, decided_at = ${when},
       final_inquiry_type_id = ${wrong.type ? other.type : 't.suggested_inquiry_type_id'},
       final_pillar_id = ${wrong.pillar ? other.pillar : 't.suggested_pillar_id'},
       final_likely_value_id = t.suggested_likely_value_id,
       final_is_spam = ${wrong.spam ? 'not coalesce(t.suggested_is_spam, false)' : 't.suggested_is_spam'},
       final_owner_user_id = ${wrong.owner ? other.owner : 't.suggested_owner_user_id'}
     where t.id = ?`,
    [Object.keys(wrong).length ? 'changed' : 'accepted', adminId, id],
  );
  // 4 reviewed: still not enough.
  for (const r of rows.slice(0, 4)) await review(r.id);
  dash = (await admin.get('/admin')).text;
  t.check('4 reviewed is still "Not enough reviewed inquiries yet."', (dash.split('data-ai-accuracy')[1] || '').includes('Not enough reviewed inquiries yet.'));
  // 8 reviewed in the window: type differs on 2, pillar on 4, spam on 0, owner on 6.
  for (const r of rows.slice(4, 8)) await review(r.id);
  await review(rows[0].id, { type: true, pillar: true, owner: true });
  await review(rows[1].id, { type: true, pillar: true, owner: true });
  await review(rows[2].id, { pillar: true, owner: true });
  await review(rows[3].id, { pillar: true, owner: true });
  await review(rows[4].id, { owner: true });
  await review(rows[5].id, { owner: true });
  // Not counted: one reviewed 100 days ago, and the rest still pending.
  await review(rows[8].id, { type: true, spam: true }, `now() - interval '100 days'`);
  dash = (await admin.get('/admin')).text;
  const card = (dash.split('data-ai-accuracy')[1] || '').split('</section>')[0];
  const figure = (name) => (card.match(new RegExp(`data-accuracy="${name}">([^<]*)<`)) || [])[1];
  t.check('8 reviewed inquiries are counted (old and pending ones are not)', figure('reviewed') === '8', String(figure('reviewed')));
  t.check('type 75%, pillar 50%, spam 100%, owner 25%', figure('type') === '75%' && figure('pillar') === '50%' && figure('spam') === '100%' && figure('owner') === '25%', ['type', 'pillar', 'spam', 'owner'].map(figure).join(' '));
  const since = fmtDateNumeric(new Date(Date.now() - 90 * 24 * 60 * 60 * 1000));
  t.check('the note says "Based on 8 reviewed inquiries since MM/DD/YYYY."', card.includes(`Based on 8 reviewed inquiries since ${since}.`), since);
  t.check('nothing else: no table or chart, and one link (the AI call log)', !/<table|<svg/.test(card) && (card.match(/<a /g) || []).length === 1 && card.includes('href="/admin/data/ai-calls"'));

  // Home with nothing approved: the line is left out (done last; it empties the public results).
  await sql(`update field.field_entry set review_status_id = (select id from field.review_status where code = 'pending') where review_status_id = (select id from field.review_status where code = 'approved')`);
  const empty = (await client().get('/')).text;
  t.check('with no approved entries the line is left out', empty.includes('Results so far') && !empty.includes('last updated'));
});
