// CRM-01: every number on the dashboard, every inbox tab badge, the sidebar
// badge and the owner pop-up's "(N open)" is the number of rows of the list it
// links to, and archived and erased contacts count nowhere.
//
// The test reads the real pages with an HTTP client and counts the rows of
// every list it links to (following Next links across pages), so it compares
// what a person would see, not a second copy of the query. A few numbers are
// also checked against plain SQL.
//
// It then closes, archives and erases a contact that has an unanswered,
// overdue inquiry, and repeats every comparison after each step (the old code
// kept counting archived and erased contacts in the overdue card).

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const me = (await sql(`select id from core.staff_user where email = 'admin.demo@example.org'`))[0].id;

  const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'");
  const num = (s) => Number(String(s).replace(/,/g, ''));

  // Every inquiry id in a list, following Next links.
  async function rowsOf(path) {
    const ids = [];
    let url = path;
    for (let i = 0; i < 40 && url; i += 1) {
      const res = await admin.get(url);
      if (res.status !== 200) return null;
      const body = res.text.slice(res.text.indexOf('<tbody>'), res.text.indexOf('</tbody>'));
      for (const m of body.matchAll(/<a href="\/admin\/inquiries\/(\d+)"/g)) if (!ids.includes(m[1])) ids.push(m[1]);
      const next = res.text.match(/<a class="button button-outline button-small" href="([^"]+)">Next<\/a>/);
      url = next ? decode(next[1]) : null;
    }
    return ids.length;
  }

  async function checkEverything(label) {
    // ---- dashboard cards and widgets
    const dash = (await admin.get('/admin')).text;
    const metric = (name) => {
      const m = dash.match(new RegExp(`data-metric="${name}">([0-9,]+)<`));
      return m ? num(m[1]) : null;
    };
    const cardLink = (name) => {
      const m = dash.match(new RegExp(`<a class="stat" href="([^"]+)">\\s*<b>[^<]*</b>\\s*<span class="figure[^"]*" data-metric="${name}"`));
      return m ? decode(m[1]) : null;
    };
    const open = metric('open');
    const overdue = metric('overdue');
    t.check(`${label}: Open inquiries card equals the rows of the list it opens`, open !== null && open === (await rowsOf(cardLink('open'))), `${open} vs ${await rowsOf(cardLink('open'))} (${cardLink('open')})`);
    t.check(`${label}: Overdue inquiries card equals the rows of the list it opens`, overdue !== null && overdue === (await rowsOf(cardLink('overdue'))), `${overdue} vs ${await rowsOf(cardLink('overdue'))}`);
    const mine = metric('mine');
    const unassigned = metric('unassigned');
    t.check(`${label}: Assigned to me equals its tab`, mine === (await rowsOf('/admin/inquiries?tab=mine')), `${mine}`);
    t.check(`${label}: Unassigned equals its tab`, unassigned === (await rowsOf('/admin/inquiries?tab=unassigned')), `${unassigned}`);
    // The widgets list the first rows of those tabs and say how many there are in all.
    // v0.7: a widget loads up to 50 rows (it shows 5 at a time and scrolls inside itself).
    const widgetRows = (key) => {
      const part = dash.slice(dash.indexOf(`data-widget="${key}"`));
      const list = part.slice(0, part.indexOf('</section>'));
      return (list.match(/href="\/admin\/inquiries\/\d+"/g) || []).length;
    };
    t.check(`${label}: a widget lists min(50, total) rows`, widgetRows('mine') === Math.min(50, mine) && widgetRows('unassigned') === Math.min(50, unassigned), `${widgetRows('mine')}/${mine}, ${widgetRows('unassigned')}/${unassigned}`);
    if (unassigned > 50) t.check(`${label}: a cut-off list says "Showing 50 of N"`, dash.includes(`Showing 50 of ${unassigned}.`));

    // ---- the independent SQL definition of open and overdue
    const [{ n: sqlOpen }] = await sql(`select count(*)::int n from crm.inquiry i join crm.contact c on c.id = i.contact_id join crm.contact_status s on s.id = c.contact_status_id
      where not i.is_spam and c.archived_at is null and c.erased_at is null and s.code in ('new','contacted','in_conversation')`);
    const [{ n: sqlOverdue }] = await sql(`select count(*)::int n from report.v_overdue_inquiry o join crm.contact c on c.id = o.contact_id where c.archived_at is null and c.erased_at is null`);
    t.check(`${label}: open card equals plain SQL`, open === sqlOpen, `${open} vs ${sqlOpen}`);
    t.check(`${label}: overdue card equals plain SQL (no archived or erased contacts)`, overdue === sqlOverdue, `${overdue} vs ${sqlOverdue}`);

    // ---- inbox: every tab badge equals the rows of the tab
    const inbox = (await admin.get('/admin/inquiries')).text;
    const tabs = [...inbox.matchAll(/<a href="(\/admin\/inquiries\?[^"]*tab=(\w+)[^"]*)"[^>]*>([^<]+)<span class="tab-count">([0-9,]+)<\/span>/g)];
    t.check(`${label}: the inbox has three tab badges`, tabs.length === 3, String(tabs.length));
    for (const m of tabs) {
      const rows = await rowsOf(decode(m[1]));
      t.check(`${label}: tab ${m[2]} badge equals its rows`, num(m[4]) === rows, `${m[4]} vs ${rows}`);
    }
    // the tile above the inbox
    const tile = inbox.match(/<a class="stat" href="([^"]+)"><b>No response after 5 business days<\/b><span class="figure[^"]*">([0-9,]+)</);
    t.check(`${label}: the inbox's overdue tile equals its list`, tile && num(tile[2]) === (await rowsOf(decode(tile[1]))), tile ? tile[2] : 'missing');

    // ---- sidebar badge: the Inquiries item opens /admin/inquiries (Assigned to Me)
    const badge = inbox.match(/<a href="\/admin\/inquiries"[^>]*>(?:<svg.*?<\/svg>)?<span>Inquiries<\/span>(?:<span class="badge">([0-9,]+))?/s);
    const badgeN = badge && badge[1] ? num(badge[1]) : 0;
    t.check(`${label}: the sidebar badge equals the rows of the list it opens`, badgeN === mine, `${badgeN} vs ${mine}`);

    // ---- owner pop-up: "(N open)" for every owner equals that owner's open inquiries
    const anyContact = (await sql(`select id from crm.contact where erased_at is null order by id limit 1`))[0].id;
    const popup = (await admin.get(`/admin/contacts/${anyContact}/owner`)).text;
    let allOwners = true;
    for (const m of popup.matchAll(/<option value="(\d+)"[^>]*>([^<]*?)(?: \(deactivated\))? \((\d+) open\)<\/option>/g)) {
      const [{ n }] = await sql(`select count(*)::int n from crm.inquiry i join crm.contact c on c.id = i.contact_id join crm.contact_status s on s.id = c.contact_status_id
        where c.owner_user_id = ? and not i.is_spam and c.archived_at is null and c.erased_at is null and s.code in ('new','contacted','in_conversation')`, [m[1]]);
      if (n !== Number(m[3])) { allOwners = false; t.check(`${label}: owner ${m[2]} "(N open)"`, false, `${m[3]} vs ${n}`); }
    }
    t.check(`${label}: every owner's "(N open)" equals their open inquiries`, allOwners);
    const mineInPopup = popup.match(new RegExp(`<option value="${me}"[^>]*>[^<]*\\((\\d+) open\\)`));
    t.check(`${label}: my "(N open)" equals my Assigned to Me tab`, mineInPopup && Number(mineInPopup[1]) === mine, mineInPopup ? mineInPopup[1] : 'missing');
  }

  await checkEverything('start');

  // ---- a contact of mine with an unanswered inquiry that is overdue
  const [{ id: statusNew }] = await sql(`select id from crm.contact_status where code = 'new'`);
  const [{ id: typeId }] = await sql(`select id from crm.inquiry_type order by id limit 1`);
  const [{ id: contactId }] = await sql(
    `insert into crm.contact (first_name, last_name, email, contact_status_id, owner_user_id) values ('Overdue', 'Tester', 'overdue.tester@example.org', ?, ?) returning id`,
    [statusNew, me]
  );
  await sql(`insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at, submitted_at) values (?, ?, 'Nobody answered me', '/contact', now(), now() - interval '20 days')`, [contactId, typeId]);
  // These rows went in with SQL, not through the app, so the app's 30-second
  // sidebar badge memory (LOAD-08) was never told; forget it, as a real save would.
  require('../../src/services/nav-counts').clear();
  await checkEverything('with a new overdue inquiry');
  const dashWith = (await admin.get('/admin')).text;
  t.check('the new overdue inquiry is on the dashboard', dashWith.includes('Overdue Tester'));

  // ---- close it
  const closed = await admin.submit(`/admin/contacts/${contactId}/status`, { status: 'closed' }, `/admin/contacts/${contactId}/status`);
  t.check('closing the contact works', closed.status === 302, String(closed.status));
  await checkEverything('after closing the contact');

  // ---- reopen, then archive it
  await admin.submit(`/admin/contacts/${contactId}/status`, { status: 'new' }, `/admin/contacts/${contactId}/status`);
  await checkEverything('after reopening the contact');
  const archived = await admin.submit(`/admin/contacts/${contactId}/archive`, {}, `/admin/contacts/${contactId}`);
  t.check('archiving works', archived.status === 302, String(archived.status));
  await checkEverything('after archiving the contact');
  const dashArchived = (await admin.get('/admin')).text;
  t.check('an archived contact is not on the dashboard', !dashArchived.includes('Overdue Tester'));

  // ---- restore, then erase it
  await admin.submit(`/admin/contacts/${contactId}/restore`, {}, `/admin/contacts/${contactId}`);
  await checkEverything('after restoring the contact');
  const erased = await admin.submit(`/admin/contacts/${contactId}/erase`, { confirm: 'ERASE' }, `/admin/contacts/${contactId}`);
  t.check('erasing works', erased.status === 302, String(erased.status));
  await checkEverything('after erasing the contact');
  const dashErased = (await admin.get('/admin')).text;
  t.check('an erased contact is not on the dashboard', !dashErased.includes('Erased Erased'));

  // ---- the sidebar badge is the same number on a page that is not the inbox
  const other = (await admin.get('/admin/contacts')).text;
  const badge2 = other.match(/<a href="\/admin\/inquiries"[^>]*>(?:<svg.*?<\/svg>)?<span>Inquiries<\/span>(?:<span class="badge">([0-9,]+))?/s);
  const mine2 = num((dashErased.match(/data-metric="mine">([0-9,]+)</) || [])[1]);
  t.check('the sidebar badge is the same on every admin page', (badge2 && badge2[1] ? num(badge2[1]) : 0) === mine2);
});
