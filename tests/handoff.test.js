// Acceptance test: client handoff (team decision "Client handoff test").
//
//   An SRCA staff member with no developer help can publish an update to a
//   page, approve a field entry, and export the CRM to CSV. Each must be
//   reachable from the admin navigation in no more than three clicks from
//   the dashboard.
//
// The test starts each task on the dashboard, counts its clicks, and puts
// the demo data back the way it found it.
// Usage: node tests/handoff.test.js

const fs = require('node:fs');
const { startApp, launch, signIn, knex } = require('./helpers');

const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function main() {
  const { base, close } = await startApp(3113);
  const browser = await launch();
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })).newPage();
  page.on('dialog', (d) => d.accept()); // "Publish Home? Visitors will see the changes straight away."
  const click = async (selector) => Promise.all([page.waitForNavigation(), page.click(selector)]);

  try {
    await signIn(page, base, 'admin.demo@example.org', 'SrcaDemo-2026');

    // --- 1. Publish an update to a page: Site management > edit > Publish (2 clicks).
    const block = () => knex('page_block as b').join('page as p', 'p.id', 'b.page_id').where({ 'p.slug': 'home', 'b.block_key': 'hero_headline' }).first('b.id', 'b.text_value');
    const original = (await block()).text_value;
    const updated = `${original} (handoff test)`;
    await page.goto(`${base}/admin`);
    await click('.sidebar a:has-text("Site management")');
    await page.fill('#f_hero_headline', updated);
    await click('.page-head button:has-text("Publish")');
    check('Publish a page update in 2 clicks from the dashboard', (await block()).text_value === updated);
    const home = await (await fetch(`${base}/`)).text();
    check('The public home page shows the published headline', home.includes('(handoff test)'));
    // Put the headline back the same way a staff member would.
    await page.goto(`${base}/admin/site`);
    await page.fill('#f_hero_headline', original);
    await click('.page-head button:has-text("Publish")');
    check('Headline restored', (await block()).text_value === original);

    // --- 2. Approve a field entry: Field entries > Approve and publish (2 clicks).
    await page.goto(`${base}/admin`);
    await click('.sidebar a:has-text("Field entries")');
    const entryId = await page.getAttribute('.item-list a[aria-current="true"]', 'data-entry-id');
    await click('button:has-text("Approve and publish")');
    const entry = await knex('field_entry as e').join('review_status as rs', 'rs.id', 'e.review_status_id').where('e.id', entryId).first('rs.code as status');
    check('Approve a field entry in 2 clicks from the dashboard', entry.status === 'approved');
    // Return it to the queue so the demo still has it waiting.
    const pending = await knex('review_status').where({ code: 'pending' }).first('id');
    await knex('field_entry').where({ id: entryId }).update({ review_status_id: pending.id, reviewed_by: null, reviewed_at: null, review_note: null });

    // --- 3. Export the CRM to CSV: Inquiries > Export CSV (2 clicks).
    await page.goto(`${base}/admin`);
    await click('.sidebar a:has-text("Inquiries")');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('a:has-text("Export CSV")')]);
    const csv = fs.readFileSync(await download.path(), 'utf8');
    const lines = csv.trim().split(/\r?\n/);
    check('Export the CRM to CSV in 2 clicks from the dashboard', lines.length > 10 && /email/i.test(lines[0]), `${lines.length - 1} contacts exported`);
    const logged = await knex('audit_log').where({ action: 'export_csv' }).orderBy('id', 'desc').first('summary');
    check('The export is recorded in the audit log', Boolean(logged));
  } finally {
    await browser.close();
    await close();
    await knex.destroy();
  }

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed.`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
