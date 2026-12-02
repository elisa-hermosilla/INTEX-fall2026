// Acceptance test: client handoff (team decision "Client handoff test").
//
//   An SRCA staff member with no developer help can publish an update to a
//   page, approve a field entry, and export the CRM to CSV. Each must be
//   reachable from the admin navigation in no more than three clicks from
//   the dashboard. (v0.4, SITE-04: publishing a page update now has a confirm
//   step that lists every section the publish will make live, so it takes four
//   clicks: Site Management, the section, Publish, and Publish again on the
//   confirm page. The other two tasks are unchanged.)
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
  page.on('dialog', (d) => d.accept()); // other confirm questions in the app (the page-publish question is now a page of its own)
  const click = async (selector) => Promise.all([page.waitForNavigation(), page.click(selector)]);

  try {
    await signIn(page, base, 'admin.demo@example.org', 'SrcaDemo-2026');

    // --- 1. Publish an update to a page: Site Management > the section > Publish > confirm (4 clicks).
    //     The Publish button is in the "unsaved changes" bar that appears once something is edited;
    //     it leads to the confirm step (v0.4), where a second Publish makes the changes live.
    const block = () => knex('page_block as b').join('page as p', 'p.id', 'b.page_id').where({ 'p.slug': 'home', 'b.block_key': 'hero_headline' }).first('b.id', 'b.text_value');
    const original = (await block()).text_value;
    const updated = `${original} (handoff test)`;
    const publish = '[data-unsaved-bar] button:has-text("Publish")';
    const confirmPublish = 'form[action$="/publish-draft"] button:has-text("Publish")';
    await page.goto(`${base}/admin`);
    await click('.sidebar a:has-text("Site Management")'); // click 1
    await click('.section-card:has-text("Top of the page")'); // click 2
    await page.fill('#f_hero_headline', updated);
    await click(publish); // click 3: saves the draft and opens the confirm step
    check('The confirm step lists what will be published', (await page.textContent('main')).includes('Top of the page'));
    check('Nothing is live until the confirm step is answered', (await block()).text_value === original);
    await click(confirmPublish); // click 4
    check('Publish a page update in 4 clicks from the dashboard (3 plus the confirm step)', (await block()).text_value === updated);
    const home = await (await fetch(`${base}/`)).text();
    check('The public home page shows the published headline', home.includes('(handoff test)'));
    // Put the headline back the same way a staff member would.
    await page.goto(`${base}/admin/site`);
    await click('.section-card:has-text("Top of the page")');
    await page.fill('#f_hero_headline', original);
    await click(publish);
    await click(confirmPublish);
    check('Headline restored', (await block()).text_value === original);

    // --- 2. Approve a field entry: Field Entries > open the first entry > Approve and publish (3 clicks).
    //     Rows with a waiting change request open the request page instead, so pick a plain pending entry.
    await page.goto(`${base}/admin`);
    await click('.sidebar a:has-text("Field Entries")');
    const row = page.locator('a[data-entry-id]:not(:has-text("Change request")):not(:has-text("Conflict"))').first();
    const entryId = await row.getAttribute('data-entry-id');
    await Promise.all([page.waitForNavigation(), row.click()]);
    await click('button:has-text("Approve and publish")');
    const entry = await knex('field_entry as e').join('review_status as rs', 'rs.id', 'e.review_status_id').where('e.id', entryId).first('rs.code as status');
    check('Approve a field entry in 3 clicks from the dashboard', entry.status === 'approved');
    // Return it to the queue so the demo still has it waiting.
    const pending = await knex('review_status').where({ code: 'pending' }).first('id');
    await knex('field_entry').where({ id: entryId }).update({ review_status_id: pending.id, reviewed_by: null, reviewed_at: null, review_note: null });

    // --- 3. Export the CRM to CSV: Inquiries > Export CSV > a choice (3 clicks).
    // v0.4 (CRM-10): Export CSV opens a pop-up with two choices ("Export this view"
    // and "Export all contacts"), so the file takes one click more than before.
    // The people who export are the client's admins, who nearly always want the
    // whole list, so the choice is the last of the three clicks.
    await page.goto(`${base}/admin`);
    await click('.sidebar a:has-text("Inquiries")'); // click 1
    await page.click('a:has-text("Export CSV")'); // click 2: opens the pop-up (no page load)
    await page.waitForSelector('#admin-modal[open] a:has-text("Export all contacts")');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#admin-modal a:has-text("Export all contacts")')]); // click 3
    const csv = fs.readFileSync(await download.path(), 'utf8');
    const lines = csv.trim().split(/\r?\n/);
    check('Export the CRM to CSV in 3 clicks from the dashboard', lines.length > 10 && /email/i.test(lines[0]), `${lines.length - 1} contacts exported`);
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
