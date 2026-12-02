// v0.5 admin pages: Site Management cards, the Donor Newsletter filter and
// search, and the color-coded dashboard numbers.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');

  // ------------------------------------------------------------------ Site Management
  const site = (await admin.get('/admin/site')).text;
  const cards = site.match(/<details class="site-group" name="site-page"[^>]*>/g) || [];
  t.check('Site Management has one card per page, all in one exclusive group', cards.length >= 8 && cards.every((c) => c.includes('name="site-page"')), String(cards.length));
  t.check('only one card is open at first: Home (so publishing stays at three clicks)', cards.filter((c) => /\sopen/.test(c)).length === 1 && /id="page-home"[^>]*open/.test(cards[0]));
  t.check('the open card shows its section cards', /Top of the page/.test(site) && site.includes('class="section-card"'));
  const about = (await admin.get('/admin/site?page=page-about')).text;
  t.check('?page= opens that page instead', /id="page-about"[^>]* open/.test(about) && !/id="page-home"[^>]* open/.test(about));
  const junk = (await admin.get('/admin/site?page=%22%3E%3Cscript%3E')).text;
  t.check('an unknown ?page= is ignored (Home opens)', /id="page-home"[^>]* open/.test(junk));

  // ------------------------------------------------------------------ Donor Newsletter filter and search
  const userId = (await sql(`select id from core.staff_user where email = 'admin.demo@example.org'`))[0].id;
  for (let i = 1; i <= 60; i += 1) {
    await sql(`insert into cms.donor_update (title, period_start, period_end, body, status, created_by) values (?, '2026-01-01', '2026-03-31', 'x', ?, ?)`, [`Quarterly report ${i}`, i % 6 === 0 ? 'sent' : 'draft', userId]);
  }
  await sql(`insert into cms.donor_update (title, period_start, period_end, body, status, created_by) values ('Water 100% special_edition', '2026-01-01', '2026-03-31', 'x', 'approved', ?)`, [userId]);
  const rowsOf = (html) => (html.match(/href="\/admin\/updates\/\d+">[^<]*</g) || []).filter((m) => !m.includes('Open'));
  const all = (await admin.get('/admin/updates')).text;
  t.check('the list has a title search and a status filter', all.includes('name="q"') && all.includes('name="status"'));
  t.check('the list is paged (25 rows)', rowsOf(all).length === 25 && all.includes('Next'));
  const sent = (await admin.get('/admin/updates?status=sent')).text;
  t.check('the status filter shows only that status', rowsOf(sent).length >= 10 && !/pill[^>]*>Draft</.test(sent) && !/pill[^>]*>Approved</.test(sent));
  const both = (await admin.get('/admin/updates?status=sent&q=report%206')).text;
  t.check('search and filter work together', rowsOf(both).length === 3 && rowsOf(both).every((r) => /report (6|36|60)</.test(r)), String(rowsOf(both).length));
  const page2 = (await admin.get('/admin/updates?status=draft&q=quarterly&page=2')).text;
  t.check('the values survive paging (Previous keeps them in the address)', page2.includes('status=draft') && page2.includes('q=quarterly') && page2.includes('Previous'));
  t.check('the form shows the typed values again', /name="q"[^>]*value="quarterly"/.test(page2) && /<option value="draft" selected>/.test(page2));
  const literal = (await admin.get(`/admin/updates?q=${encodeURIComponent('100% special_')}`)).text;
  t.check('% and _ in the search are plain characters', rowsOf(literal).length === 1 && rowsOf(literal)[0].includes('Water 100%'));
  const odd = await admin.get('/admin/updates?status=nonsense&page=zzz&q[]=1');
  t.check('odd values do not break the page', odd.status === 200);

  // ------------------------------------------------------------------ color-coded numbers
  const dash = (await admin.get('/admin')).text;
  t.check('dashboard numbers use the status pill colors, with their labels kept', dash.includes('figure-chip figure-new') && dash.includes('figure-chip figure-pending') && dash.includes('figure-chip figure-success') && dash.includes('Open inquiries') && dash.includes('Field entries waiting for review') && dash.includes('People served this quarter'));
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'public', 'css', 'admin.css'), 'utf8');
  t.check('the number colors come from the pill tokens, no hex colors', /\.figure-new \{ background: var\(--status-new-bg\); color: var\(--status-new-text\)/.test(css) && !/\.figure-(new|pending|success)[^}]*#[0-9a-f]{3,6}/i.test(css));
  // AA: the text/background pairs of the tokens (large text needs 3:1, these all pass 4.5:1).
  const tokens = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'public', 'css', 'tokens.css'), 'utf8');
  const tok = (name) => (tokens.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`)) || [])[1];
  const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const pairs = ['new', 'pending', 'success', 'talking', 'danger'].map((k) => [k, ratio(tok(`status-${k}-text`), tok(`status-${k}-bg`))]);
  t.check('every number color pair passes AA (4.5:1)', pairs.every(([, r]) => r >= 4.5), pairs.map(([k, r]) => `${k} ${r.toFixed(1)}`).join(', '));
});
