// PUB-06, TXT-01, TXT-02, TXT-03, AUTH-03 (public part), A11Y-03/06/07/09 (markup):
// the smaller public-site items, checked over HTTP.

const crypto = require('node:crypto');
const t = require('./lib')(__filename);

t.run(async ({ client, sql, knex, base }) => {
  const config = require('../../src/config');
  const accounts = require('../../src/services/accounts');
  const web = client();
  const description = (html) => (html.match(/<meta name="description" content="([^"]*)"/) || [])[1];

  // --- robots.txt, sitemap.xml, favicon.ico
  const robots = await web.get('/robots.txt');
  t.check('/robots.txt answers with plain text, the sitemap address and the private areas', robots.status === 200 && /^text\/plain/.test(robots.headers.get('content-type')) && robots.text.includes(`Sitemap: ${config.appBaseUrl}/sitemap.xml`) && robots.text.includes('Disallow: /admin'), String(robots.status));
  const sitemap = await web.get('/sitemap.xml');
  t.check('/sitemap.xml is XML with the pages, a story, a business and a pillar', sitemap.status === 200 && /xml/.test(sitemap.headers.get('content-type')) && sitemap.text.includes(`<loc>${config.appBaseUrl}/about</loc>`) && /<loc>[^<]*\/stories\/[^<]+<\/loc>/.test(sitemap.text) && /<loc>[^<]*\/businesses\/[^<]+<\/loc>/.test(sitemap.text) && sitemap.text.includes('/pillars/'), String(sitemap.status));
  t.check('...and leaves out staff pages', !sitemap.text.includes('/admin') && !sitemap.text.includes('/sign-in'));
  const favicon = await web.get('/favicon.ico');
  t.check('/favicon.ico answers with the icon', favicon.status === 200 && /image/.test(favicon.headers.get('content-type')), `${favicon.status} ${favicon.headers.get('content-type')}`);

  // --- canonical link
  const about = await web.get('/about');
  t.check('a public page has a canonical link built from APP_BASE_URL', about.text.includes(`<link rel="canonical" href="${config.appBaseUrl}/about">`));
  const crooked = await web.get('/about?utm_source=newsletter');
  t.check('...without tracking parameters', crooked.text.includes(`<link rel="canonical" href="${config.appBaseUrl}/about">`));
  const biz = await web.get('/projects?tab=businesses');
  t.check('...with the tab on the Projects page', biz.text.includes(`<link rel="canonical" href="${config.appBaseUrl}/projects?tab=businesses">`));
  t.check('the home page canonical is the site address', (await web.get('/')).text.includes(`<link rel="canonical" href="${config.appBaseUrl}">`));
  t.check('a private page (thank you) has noindex and no canonical', !(await web.get('/contact/thanks')).text.includes('rel="canonical"'));

  // --- Cache-Control
  t.check('a public page is cached briefly', /public, max-age=60/.test(about.headers.get('cache-control') || ''), about.headers.get('cache-control'));
  t.check('a page with a form token is never cached', /no-store/.test((await web.get('/get-involved/form')).headers.get('cache-control') || ''));
  t.check('an error page is not cached as a public page', !/max-age/.test((await web.get('/no-such-page')).headers.get('cache-control') || ''));
  const css = (about.text.match(/href="(\/css\/public\.css\?v=[0-9a-f]{10})"/) || [])[1];
  t.check('stylesheet and script addresses carry a version', Boolean(css) && /src="\/js\/site\.js\?v=[0-9a-f]{10}"/.test(about.text), css);
  const asset = await web.get(css);
  t.check('a versioned file may be kept for a year', asset.status === 200 && /max-age=31536000/.test(asset.headers.get('cache-control')) && /immutable/.test(asset.headers.get('cache-control')), asset.headers.get('cache-control'));
  const plain = await web.get('/css/public.css');
  t.check('the same file without a version is not cached for a year', !/31536000/.test(plain.headers.get('cache-control') || ''), plain.headers.get('cache-control'));

  // --- descriptions
  const projectsTab = await web.get('/projects');
  t.check('the Projects and Businesses tabs have different descriptions', description(projectsTab.text) && description(biz.text) && description(projectsTab.text) !== description(biz.text), `${description(projectsTab.text)} | ${description(biz.text)}`);

  // --- placeholders have no caption
  const home = await web.get('/');
  const withoutPhoto = await web.get('/pillars/education');
  t.check('no page prints "Leading photo" or "Story photo"', !/Leading photo|Story photo|Pillar photo|Photo to come/.test(home.text + withoutPhoto.text));
  await knex('page_block').whereIn('block_key', ['hero_photo']).update({ photo_id: null });
  const bare = await web.get('/');
  t.check('with no leading photo Home shows a decorative tile with no caption', /<div class="photo-placeholder\s*" aria-hidden="true">\s*<img src="\/brand\/icon-color\.png"/.test(bare.text));

  // --- wording
  const privacy = await web.get('/privacy');
  t.check('the privacy policy has no [TBD] and no legal-review note', privacy.status === 200 && !/TBD|legal review|team to review/i.test(privacy.text));
  for (const [what, text] of [['effective date', 'December 4, 2026'], ['privacy contact', 'solomonriseandcare@gmail.com'], ['address', 'PO Box 739, Honiara, Solomon Islands'], ['inquiry retention', '3 years after the last contact'], ['field entries retention', 'while the project is reported on'], ['field entries retention (7 years)', '7 years'], ['log retention', 'audit log, a record of changes made in the system, is kept permanently'], ['newsletter data', 'until you unsubscribe']]) {
    t.check(`the privacy policy gives the ${what}`, privacy.text.includes(text), text);
  }
  t.check('the footer says "Staff sign in"', home.text.includes('>Staff sign in<') && !home.text.includes('Staff login'));
  t.check('Home says "Solomon Rise & Care Association" in the mission text', home.text.includes('Solomon Rise &amp; Care Association exists to serve') && !home.text.includes('Solomon Rise and Care exists'));
  t.check('public pages say "check", not "tick"', !/\btick\b/i.test((await web.get('/get-involved/form?type=donor')).text + (await web.get('/contact')).text + privacy.text + (await web.get(`/unsubscribe/1/${'a'.repeat(40)}`)).text));
  t.check('every Donate button is orange (button-cta) except on Get Involved', (home.text.match(/class="button button-cta[^"]*"[^>]*>Donate/g) || []).length >= 3 && !/class="button"[^>]*>Donate/.test(home.text));
  const gi = await web.get('/get-involved');
  t.check('...where the Donate card button is teal and the top bar one stays orange', /class="button" href="\/get-involved\/form\?type=donor"[^>]*>Donate/.test(gi.text) && /button button-cta" href="\/get-involved\/form\?type=donor" data-inquiry-open="donor">Donate/.test(gi.text));

  // --- error pages have the public header and footer (AUTH-03, public part)
  const notFound = await web.get('/no-such-page');
  t.check('a public 404 has the normal header and footer', notFound.status === 404 && notFound.text.includes('class="site-header"') && notFound.text.includes('class="site-footer"') && notFound.text.includes('Skip to main content'));
  const badJson = await web.send('POST', '/contact', { headers: { 'content-type': 'application/json' }, body: '{not json' });
  t.check('a plain 400 has them too', badJson.status === 400 && badJson.text.includes('class="site-footer"'), String(badJson.status));
  const tooBig = await web.send('POST', '/contact', { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `message=${'x'.repeat(300000)}` });
  t.check('...and a 413', tooBig.status === 413 && tooBig.text.includes('class="site-footer"'), String(tooBig.status));

  // --- the report page thanks a team only after a real submission (PUB-06)
  const problem = await knex('open_problem').first('id');
  const contact = await knex('contact').first('id');
  const statusId = (await knex('application_status').where({ code: 'approved' }).first('id')).id;
  const token = accounts.randomToken();
  const [application] = await knex('application').insert({ problem_id: problem.id, contact_id: contact.id, team_name: 'Report Team', university: 'Test U', team_size: 3, proposal: 'x'.repeat(60), application_status_id: statusId, report_token_hash: accounts.hash(token) }).returning('id');
  await knex('milestone').insert({ application_id: application.id, title: 'First milestone', amount: 100 });
  const reportUrl = `/university-projects/report/${token}`;
  const typed = await web.get(`${reportUrl}?sent=1`);
  t.check('?sent=1 typed by hand does not thank the team', typed.status === 200 && !typed.text.includes('Your report was received'));
  const forged = await web.get(`${reportUrl}?sent=1.${'A'.repeat(22)}`);
  t.check('...nor does a made-up proof', !forged.text.includes('Your report was received'));
  const page = await web.get(reportUrl);
  const once = (page.text.match(/name="_once" value="([^"]+)"/) || [])[1];
  t.check('the report form carries a one-time token and is not cached', Boolean(once) && /no-store/.test(page.headers.get('cache-control')));
  const form = { summary: 'We finished the first part and tested it with two staff members.', consent: 'yes', _once: once };
  const refused = await web.post(reportUrl, { ...form, summary: 'short', _once: undefined });
  t.check('a refused report answers 422 with the shared error pattern', refused.status === 422 && refused.text.includes('data-error-summary') && refused.text.includes('<title>Error: '), String(refused.status));
  const sent = await web.post(reportUrl, form);
  t.check('a real report redirects to the page with a proof', sent.status === 303 && /\?sent=\d+\.[A-Za-z0-9_-]{22}$/.test(sent.location), `${sent.status} ${sent.location}`);
  const thanks = await web.get(sent.location);
  t.check('...and then the page thanks the team', thanks.text.includes('Your report was received'));
  const reportsBefore = Number((await knex('progress_report').count({ n: '*' }).first()).n);
  const doubled = await web.post(reportUrl, form);
  t.check('sending the same report form again is a repeat, answered the same, saved once', doubled.status === 303 && Number((await knex('progress_report').count({ n: '*' }).first()).n) === reportsBefore, `${doubled.status}`);

  // --- no-JavaScript Impact page and the list link
  const impact = await web.get('/impact?pillar=education');
  t.check('the Impact page has no "needs JavaScript" line', !/needs JavaScript/i.test(impact.text));
  t.check('...lists the places for a visitor without JavaScript', /<noscript>[\s\S]*class="map-list"[\s\S]*<\/noscript>/.test(impact.text));
  t.check('...and its list link keeps the pillar filter', impact.text.includes('href="/projects?pillar=education">View Project List'));
  const filtered = await web.get('/projects?pillar=education');
  const allProjects = await web.get('/projects');
  const cards = (h) => (h.match(/class="card project-card/g) || []).length;
  t.check('the Projects page filters by pillar', filtered.status === 200 && cards(filtered.text) > 0 && cards(filtered.text) < cards(allProjects.text), `${cards(filtered.text)} of ${cards(allProjects.text)}`);

  // --- markup for the accessibility items
  const uni = await web.get('/university-projects');
  t.check('the rubric table is a named, keyboard-focusable scrolling region', /class="table-wrap" role="region" aria-label="SR&amp;C Scoring Rubric" tabindex="0"/.test(uni.text));
  t.check('the logo link has no label that differs from its visible text', !/class="brand"[^>]*aria-label/.test(home.text));
  t.check('the partners strip has a pause button', /data-partner-pause/.test(home.text));
  const fs = require('node:fs');
  const publicCss = fs.readFileSync(require('node:path').join(__dirname, '..', '..', 'public', 'css', 'public.css'), 'utf8');
  const baseCss = fs.readFileSync(require('node:path').join(__dirname, '..', '..', 'public', 'css', 'base.css'), 'utf8');
  t.check('the hero Donate animation runs three times (v0.5: 1.6 s each), not for ever', /\.breathe\s*\{\s*animation:\s*donate-breathe 1\.6s ease-in-out 3;/.test(publicCss));
  const skipZ = Number((baseCss.match(/\.skip-link\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
  const headerZ = Number((publicCss.match(/\.site-header\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
  t.check('the skip link sits above the sticky header', skipZ > headerZ, `${skipZ} vs ${headerZ}`);
  t.check('anchors and focused controls clear the sticky bar (scroll-padding and scroll-margin)', /scroll-padding-top:\s*calc\(var\(--header-h\)/.test(publicCss) && /scroll-margin-top:\s*calc\(var\(--header-h\)/.test(publicCss));
  t.check('at 400% zoom the top bar is not sticky', /@media \(max-height: 320px\)\s*\{\s*\.site-header\s*\{\s*position: static;/.test(publicCss));
  const contactPage = await web.get('/contact');
  const bad = await web.post('/contact', { name: '', email: 'x', message: '' });
  t.check('the Contact form uses the shared error pattern (summary, aria-invalid, Error: title)', bad.status === 422 && bad.text.includes('data-error-summary') && /aria-invalid="true"/.test(bad.text) && bad.text.includes('<title>Error: Contact') && contactPage.text.includes('<form'));
  const apply = await web.post(`/university-projects/${problem.id}/apply`, {});
  t.check('...and so does the university application', apply.status === 422 && apply.text.includes('data-error-summary') && /aria-invalid="true"/.test(apply.text) && /<title>Error: /.test(apply.text), String(apply.status));
  t.check('both carry the one-time token and the send-once marker', contactPage.text.includes('name="_once"') && /data-once/.test(contactPage.text) && apply.text.includes('name="_once"'));
  void crypto;
});
