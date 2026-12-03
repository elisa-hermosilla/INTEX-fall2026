// v0.7: the admin dashboard's widgets.
//
//   - list widgets show 5 rows and scroll inside themselves; the footer link
//     stays in view; a short list has no scroll area
//   - four new widgets: Entries to review, Inquiries by status, University
//     board to-do, Field staff last sync (admins only)
//   - every count equals the list its link opens
//   - the widgets are packed: one sits directly under a short one
//   - without JavaScript the lists still scroll and the footer is still there

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, launch, base, helpers, PASSWORD }) => {
  const admin = client();
  const editor = client();
  const viewer = client();
  await signIn(admin, 'admin.demo@example.org');
  await signIn(editor, 'editor.demo@example.org');
  await signIn(viewer, 'viewer.demo@example.org');
  const widget = (html, key) => {
    const at = html.indexOf(`data-widget="${key}"`);
    return at === -1 ? '' : html.slice(at, html.indexOf('</section>', at));
  };
  const count = (html, key) => Number(((new RegExp(`data-metric="${key}">([0-9,]+)<`).exec(html) || [])[1] || 'NaN').replace(/,/g, ''));
  // Every inquiry in an inbox list, following Next links (as crm-01 counts them).
  async function rowsOf(path) {
    const ids = new Set();
    let url = path;
    for (let i = 0; i < 40 && url; i += 1) {
      const res = await admin.get(url);
      if (res.status !== 200) return NaN;
      const body = res.text.slice(res.text.indexOf('<tbody>'), res.text.indexOf('</tbody>'));
      for (const m of body.matchAll(/<a href="\/admin\/inquiries\/(\d+)"/g)) ids.add(m[1]);
      const next = res.text.match(/<a class="button button-outline button-small" href="([^"]+)">Next<\/a>/);
      url = next ? next[1].replace(/&amp;/g, '&') : null;
    }
    return ids.size;
  }

  // ------------------------------------------------------------------ data
  // Two field workers with known sync times, one of them stale; one never synced.
  await sql(`update core.staff_user set last_synced_at = now() - interval '2 hours' where email = 'field.demo@example.org'`);
  await sql(`update core.staff_user set last_synced_at = now() - interval '9 days' where email = 'field2.demo@example.org'`);
  const roleField = (await sql(`select id from core.role where code = 'field_staff'`))[0].id;
  const [{ id: fresh }] = await sql(`insert into core.staff_user (first_name, last_name, email, password_hash) values ('Nita', 'Newphone', 'nita.newphone@example.org', 'x') returning id`);
  await sql(`insert into core.user_role (user_id, role_id) values (?, ?)`, [fresh, roleField]);
  const [{ id: gone }] = await sql(`insert into core.staff_user (first_name, last_name, email, password_hash, is_active) values ('Olly', 'Oldhand', 'olly.oldhand@example.org', 'x', false) returning id`);
  await sql(`insert into core.user_role (user_id, role_id) values (?, ?)`, [gone, roleField]);

  let dash = (await admin.get('/admin')).text;

  // ------------------------------------------------------------------ Entries to review
  const review = widget(dash, 'review');
  const pending = (await sql(`select count(*)::int n from field.field_entry e join field.review_status rs on rs.id = e.review_status_id where rs.code = 'pending'`))[0].n;
  t.check('the demo data has more than 5 entries waiting', pending > 5, String(pending));
  t.check('Entries to review is on the dashboard', review.includes('Entries to review') && review.includes('All Pending Entries'));
  const reviewCount = count(dash, 'review');
  const tile = Number((/Field entries waiting for review<\/b>\s*<span[^>]*>([0-9,]+)</.exec(dash) || [])[1]);
  t.check('its count equals the tile above and the sidebar badge', reviewCount === tile && reviewCount >= pending, `${reviewCount} / ${tile}`);
  const reviewRows = review.match(/href="\/admin\/entries\/[0-9a-f-]+"/g) || [];
  t.check('it lists min(50, count) entries, each a link to the entry', reviewRows.length === Math.min(50, reviewCount), `${reviewRows.length}`);
  // The listed entries, in the order shown, must run from the oldest upload to the newest.
  const listed = reviewRows.map((r) => r.slice('href="/admin/entries/'.length, -1));
  const times = new Map((await sql(`select id, synced_at from field.field_entry where id = any(?)`, [listed])).map((r) => [r.id, new Date(r.synced_at).getTime()]));
  t.check('...oldest upload first', listed.length > 1 && listed.every((id, i) => i === 0 || times.get(listed[i - 1]) <= times.get(id)));
  t.check('a viewer sees it too', widget((await viewer.get('/admin')).text, 'review').includes('All Pending Entries'));

  // ------------------------------------------------------------------ Inquiries by status
  const statuses = widget(dash, 'statuses');
  const codes = (statuses.match(/data-status="([a-z_]+)"/g) || []).map((s) => s.slice(13, -1));
  t.check('Inquiries by status lists the five statuses in order', codes.join() === 'new,contacted,in_conversation,partner_donor,closed', codes.join());
  const links = [...statuses.matchAll(/href="(\/admin\/inquiries\?tab=all&amp;status=\d+)"[^>]*><span>[^<]*<\/span><span class="tab-count">([0-9,]+)</g)];
  let agree = links.length === 5;
  const detail = [];
  for (const [, href, shown] of links) {
    const total = await rowsOf(href.replace(/&amp;/g, '&'));
    detail.push(`${shown}=${total}`);
    if (Number(shown.replace(/,/g, '')) !== total) agree = false;
  }
  t.check('each count equals the rows of the list it opens', agree, detail.join(' '));

  // ------------------------------------------------------------------ University board to-do
  const uni = widget(dash, 'university');
  const [{ n: apps }] = await sql(`select count(*)::int n from uni.application a join uni.application_status st on st.id = a.application_status_id join uni.open_problem p on p.id = a.problem_id where st.code in ('submitted','under_review') and p.archived_at is null`);
  const [{ n: reports }] = await sql(`select count(*)::int n from uni.progress_report r where r.accepted_at is null`);
  t.check('University board to-do counts waiting applications plus waiting reports', count(dash, 'university') === apps + reports, `${count(dash, 'university')} vs ${apps}+${reports}`);
  t.check('...and lists them with links to the application', (uni.match(/href="\/admin\/university\/applications\/\d+"/g) || []).length === apps + reports && uni.includes('University Board'));
  if (apps) t.check('an application row says it is an application to review', uni.includes('Application to review'));
  if (reports) t.check('a report row says it is a progress report to accept', uni.includes('Progress report to accept'));
  // Empty: decide everything, and the widget says so.
  await sql(`update uni.application set application_status_id = (select id from uni.application_status where code = 'declined')`);
  await sql(`update uni.progress_report set accepted_at = now() where accepted_at is null`);
  t.check('with nothing waiting it says so', widget((await admin.get('/admin')).text, 'university').includes('No applications or reports are waiting.'));

  // ------------------------------------------------------------------ Field staff last sync
  const sync = widget(dash, 'sync');
  t.check('Field staff last sync is on an admin\'s dashboard', sync.includes('Field staff last sync') && sync.includes('Users &amp; Access'));
  // The demo admin also holds the Field staff role and has never synced, so the list is not only the people made above.
  const staff = await sql(`select u.first_name || ' ' || u.last_name as name, u.last_synced_at from core.staff_user u where u.is_active and exists (select 1 from core.user_role ur join core.role r on r.id = ur.role_id where ur.user_id = u.id and r.code = 'field_staff') order by u.last_synced_at asc nulls first, u.id`);
  const never = staff.filter((u) => !u.last_synced_at).length;
  t.check('it counts active field staff only', count(dash, 'sync') === staff.length && staff.length >= 3 && !sync.includes('Olly Oldhand'), String(count(dash, 'sync')));
  const order = [...sync.matchAll(/<span class="item-title"><span>([^<]+)</g)].map((m) => m[1]);
  t.check('never synced first, then longest ago', order.join('|') === staff.map((u) => u.name).join('|') && order.indexOf('Nita Newphone') < never && order[order.length - 1] === 'John Sade', order.join(' | '));
  t.check('never synced and 9 days ago are flagged in words; 2 hours ago is not', (sync.match(/data-stale-sync/g) || []).length === never + 1 && (sync.match(/Never synced/g) || []).length === never && (sync.match(/No sync for 7 days or more/g) || []).length === 1);
  t.check('an editor does not see it', widget((await editor.get('/admin')).text, 'sync') === '');
  t.check('a viewer does not see it', widget((await viewer.get('/admin')).text, 'sync') === '');

  // ------------------------------------------------------------------ in the browser: 5 rows, scroll, footer, packing
  const unassigned = count(dash, 'unassigned');
  t.check('the demo data has more than 5 unassigned inquiries', unassigned > 5, String(unassigned));
  // Five reviewed triage rows, so the accuracy widget shows its four figures.
  const adminId = (await sql(`select id from core.staff_user where email = 'admin.demo@example.org'`))[0].id;
  await sql(
    `insert into crm.ai_triage (inquiry_id, suggested_inquiry_type_id, suggested_is_spam, final_inquiry_type_id, final_is_spam, decision, decided_by, decided_at)
     select i.id, i.inquiry_type_id, false, i.inquiry_type_id, false, 'accepted', ?, now() from crm.inquiry i where not exists (select 1 from crm.ai_triage t where t.inquiry_id = i.id) order by i.id limit 5`,
    [adminId],
  );

  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await helpers.signIn(page, base, 'admin.demo@example.org', PASSWORD);
  await page.goto(`${base}/admin`);

  const measure = (key) => page.evaluate((k) => {
    const card = document.querySelector(`[data-widget="${k}"]`);
    const area = card.querySelector('[data-dash-scroll]');
    const more = card.querySelector('.dash-more a').getBoundingClientRect();
    const box = card.getBoundingClientRect();
    if (!area) return { area: false };
    const items = [...area.querySelectorAll('.item-list > li')];
    const a = area.getBoundingClientRect();
    const fully = items.filter((li) => { const r = li.getBoundingClientRect(); return r.top >= a.top - 1 && r.bottom <= a.bottom + 1; }).length;
    return { area: true, items: items.length, fully, scrolls: area.scrollHeight > area.clientHeight + 1, top: area.scrollTop, tab: area.getAttribute('tabindex'), label: area.getAttribute('aria-label'), role: area.getAttribute('role'),
      moreInCard: more.top >= a.bottom - 1 && more.bottom <= box.bottom + 1, moreInView: more.bottom <= innerHeight && more.top >= 0, cardBottom: Math.round(box.bottom) };
  }, key);

  let m = await measure('unassigned');
  t.check('Unassigned shows exactly 5 rows and scrolls for the rest', m.items === Math.min(50, unassigned) && m.fully === 5 && m.scrolls, JSON.stringify(m));
  t.check('the scroll area can be reached with the keyboard and has a name', m.tab === '0' && m.role === 'region' && m.label === 'Unassigned inquiries', JSON.stringify(m));
  await page.evaluate(() => { const a = document.querySelector('[data-widget="unassigned"] [data-dash-scroll]'); a.scrollTop = a.scrollHeight; });
  const after = await measure('unassigned');
  t.check('scrolled to the end, the last row is visible', after.top > 0);
  t.check('...and the "All unassigned inquiries" link is still below the list, inside the widget, which has not grown', after.moreInCard && after.cardBottom === m.cardBottom, JSON.stringify(after));
  // With the widget on screen, its footer link is on screen too, whatever the list is scrolled to.
  await page.locator('[data-widget="unassigned"]').scrollIntoViewIfNeeded();
  await page.evaluate(() => document.querySelector('[data-widget="unassigned"] h2').scrollIntoView());
  t.check('...and in view when the widget is', (await measure('unassigned')).moreInView);
  await page.evaluate(() => { document.querySelector('[data-widget="unassigned"] [data-dash-scroll]').scrollTop = 0; scrollTo(0, 0); });
  m = await measure('review');
  t.check('Entries to review also shows 5 rows and scrolls', m.fully === 5 && m.scrolls, JSON.stringify(m));
  m = await measure('sync');
  t.check('a list of 5 or fewer has no scroll and is not a tab stop', m.items <= 5 && m.items === staff.length && !m.scrolls && m.tab === null, JSON.stringify(m));

  // AI Triage Accuracy: the four percentages are a 2 by 2 grid (Type, Pillar / Spam, Owner).
  const grid = await page.evaluate(() => [...document.querySelectorAll('[data-ai-accuracy] .accuracy-figures > div')].map((d) => { const r = d.getBoundingClientRect(); return { name: d.querySelector('dt').textContent, left: Math.round(r.left), top: Math.round(r.top) }; }));
  t.check('the four accuracy figures are a 2 by 2 grid', grid.length === 4 && grid.map((g) => g.name).join() === 'Type,Pillar,Spam,Owner'
    && grid[0].top === grid[1].top && grid[2].top === grid[3].top && grid[2].top > grid[0].top && grid[0].left === grid[2].left && grid[1].left === grid[3].left && grid[1].left > grid[0].left, JSON.stringify(grid));

  // Packed: every widget's top is the page top of the grid or directly under another widget (one gap), never lower.
  const packing = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-dash-grid] > *')].map((c) => c.getBoundingClientRect());
    const gridTop = document.querySelector('[data-dash-grid]').getBoundingClientRect().top;
    const columns = new Set(cards.map((r) => Math.round(r.left))).size;
    const gap = 24;
    const loose = cards.filter((r) => Math.abs(r.top - gridTop) > 2 && !cards.some((o) => Math.abs(o.left - r.left) < 2 && Math.abs(r.top - o.bottom - gap) <= 2)).length;
    const overlap = cards.some((r, i) => cards.some((o, j) => i < j && Math.abs(o.left - r.left) < 2 && r.top < o.bottom - 1 && o.top < r.bottom - 1));
    return { n: cards.length, columns, loose, overlap, wide: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  t.check('at 1280 px there are 8 widgets in 2 or more columns', packing.n === 8 && packing.columns >= 2, JSON.stringify(packing));
  t.check('each widget starts at the top or directly under the one above it (no gaps), and none overlap', packing.loose === 0 && !packing.overlap, JSON.stringify(packing));

  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(400);
  const phone = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-dash-grid] > *')].map((c) => c.getBoundingClientRect());
    return { columns: new Set(cards.map((r) => Math.round(r.left))).size, wide: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  t.check('on a phone it is one column with no sideways scroll', phone.columns === 1 && !phone.wide, JSON.stringify(phone));
  m = await measure('unassigned');
  t.check('...and the list is still 5 rows tall after the window changed', m.fully === 5 && m.scrolls, JSON.stringify(m));
  await context.close();

  // Without JavaScript: the list still scrolls inside the widget and the footer link is there.
  const plain = await browser.newContext({ viewport: { width: 1280, height: 900 }, javaScriptEnabled: false });
  const p2 = await plain.newPage();
  await helpers.signIn(p2, base, 'admin.demo@example.org', PASSWORD);
  await p2.goto(`${base}/admin`);
  const area = p2.locator('[data-widget="unassigned"] [data-dash-scroll]');
  const noJs = { overflow: await area.evaluate((el) => getComputedStyle(el).overflowY), max: await area.evaluate((el) => getComputedStyle(el).maxHeight), link: await p2.locator('[data-widget="unassigned"] .dash-more a').isVisible() };
  t.check('without JavaScript the list still has a limited height and scrolls, and the footer link shows', noJs.overflow === 'auto' && noJs.max !== 'none' && noJs.link, JSON.stringify(noJs));
  await browser.close();
});
