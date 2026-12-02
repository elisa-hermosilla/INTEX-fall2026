// Smoke test for every screen Area E owns, so a template or query mistake in
// any of them shows up as a failed check instead of a blank page: Site
// Management (all kinds, sections, history, confirm step), every Manage Data
// list and form, Projects & Businesses, the University Board tabs, the Audit
// Log and the email templates. It also checks the editor still loads on the
// story and newsletter editors (Area C), which share public/js/admin-editor.js.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, launch, base, helpers, PASSWORD }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const ok = async (path, extra = '') => {
    const res = await admin.get(path);
    t.check(`GET ${path} loads`, res.status === 200, `${res.status}${extra}`);
    return res;
  };

  // Site Management
  await ok('/admin/site');
  const pages = await sql(`select id, slug from cms.page where slug not like 'focus-%' order by id`);
  for (const p of pages) {
    await ok(`/admin/site/page/${p.id}/history`);
    const redirect = await admin.get(`/admin/site/page/${p.id}`);
    if (redirect.location) await ok(redirect.location);
    await ok(`/admin/site/page/${p.id}/publish`);
  }
  const pillar = (await sql('select id from core.pillar order by id limit 1'))[0].id;
  await ok(`/admin/site/pillar/${pillar}/intro`);
  await ok(`/admin/site/pillar/${pillar}/goals`);
  const project = (await sql('select id from core.project where is_active order by id limit 1'))[0].id;
  await ok(`/admin/site/project/${project}/profile`);
  const member = (await sql('select id from cms.board_member order by id limit 1'))[0].id;
  await ok(`/admin/site/board/${member}/profile`);
  await ok(`/admin/site/board/${member}/profile/preview`);

  // Manage Data: every table's list, and the form of its first row
  const tables = require('../../src/admin/data-tables');
  for (const cfg of tables) {
    if (cfg.home) continue;
    await ok(`/admin/data/${cfg.slug}`);
    if (cfg.readOnly) continue;
    const row = (await sql(`select id from ${cfg.table} order by id limit 1`))[0];
    if (row) await ok(`/admin/data/${cfg.slug}/${row.id}`);
    if (cfg.canCreate !== false) await ok(`/admin/data/${cfg.slug}/new`);
  }

  // Projects & Businesses
  await ok('/admin/projects');
  await ok('/admin/projects?tab=businesses');
  await ok('/admin/projects?status=inactive');
  await ok(`/admin/projects/${project}`);

  // University Board
  for (const tab of ['applications', 'reports', 'problems']) await ok(`/admin/university?tab=${tab}`);
  const problem = (await sql('select id from uni.open_problem order by id limit 1'))[0].id;
  await ok(`/admin/university/problems/${problem}`);
  await ok(`/admin/university/problems/${problem}/edit`);
  await ok('/admin/university/problems/new');
  const application = (await sql('select id from uni.application order by id limit 1'))[0].id;
  await ok(`/admin/university/applications/${application}`);

  // Audit Log, email templates
  await ok('/admin/audit');
  await ok('/admin/audit?q=publish&days=30');
  await ok('/admin/email-templates');

  // The editor still starts on the story and newsletter editors (Area C).
  const story = (await sql('select id from cms.story order by id limit 1'))[0];
  const update = (await sql('select id from cms.donor_update order by id limit 1'))[0];
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await helpers.signIn(page, base, 'admin.demo@example.org', PASSWORD);
  for (const path of [story && `/admin/stories/${story.id}`, update && `/admin/updates/${update.id}`].filter(Boolean)) {
    await page.goto(`${base}${path}`);
    await page.waitForSelector('.toastui-editor-ww-container [contenteditable="true"]', { timeout: 15000 }).catch(() => {});
    const state = await page.evaluate(() => ({ editors: document.querySelectorAll('.rich-editor').length, named: document.querySelectorAll('[data-rich-surface][role="textbox"]').length }));
    t.check(`${path} starts the visual editor with a name for screen readers`, state.editors >= 1 && state.named === state.editors, JSON.stringify(state));
  }
});
