// CRM-06: tab links keep the current search and filters, so the rows a tab
// opens are the rows its badge promised. views/admin/partials/list-head.ejs is
// shared by every admin list, so two other lists are checked as well.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const decode = (s) => s.replace(/&amp;/g, '&');

  const tabLinks = (html) => [...html.matchAll(/<nav class="tabs" aria-label="Views">([\s\S]*?)<\/nav>/g)].flatMap((nav) => [...nav[1].matchAll(/<a href="([^"]+)"[^>]*>([^<]+?)(?:\s*<span class="tab-count">([0-9,]+)<\/span>)?\s*<\/a>/g)]);
  async function rows(path) {
    let n = 0;
    let url = path;
    for (let i = 0; i < 40 && url; i += 1) {
      const res = await admin.get(url);
      const body = res.text.slice(res.text.indexOf('<tbody>'), res.text.indexOf('</tbody>'));
      n += (body.match(/<a href="\/admin\/inquiries\/\d+"/g) || []).length;
      const next = res.text.match(/<a class="button button-outline button-small" href="([^"]+)">Next<\/a>/);
      url = next ? decode(next[1]) : null;
    }
    return n;
  }

  // A search and a type that match some inquiries but not all (both taken from one real inquiry).
  const pick = (await sql(`select lower(c.first_name) w, i.inquiry_type_id t from crm.inquiry i join crm.contact c on c.id = i.contact_id where not i.is_spam and c.archived_at is null and c.erased_at is null order by i.id limit 1`))[0];
  const word = pick.w;
  const typeId = pick.t;

  // ---- the inbox, with a search and a filter
  const path = `/admin/inquiries?q=${encodeURIComponent(word)}&type=${typeId}&tab=all`;
  const page = (await admin.get(path)).text;
  const links = tabLinks(page);
  t.check('the inbox shows three tabs', links.length === 3, String(links.length));
  for (const [, href, label, count] of links) {
    const url = decode(href);
    t.check(`tab "${label.trim()}" keeps the search and the filter in its link`, url.includes(`q=${encodeURIComponent(word)}`) && url.includes(`type=${typeId}`), url);
    t.check(`tab "${label.trim()}" opens as many rows as its badge says`, Number(count.replace(/,/g, '')) === (await rows(url)), `${count} vs ${await rows(url)}`);
  }
  const all = decode(links[2][1]);
  const unfiltered = await rows('/admin/inquiries?tab=all');
  t.check('...and the search really narrows the list (the test is not vacuous)', (await rows(all)) > 0 && (await rows(all)) < unfiltered, `${await rows(all)} < ${unfiltered}`);

  // ---- the contact list
  const contactsPage = (await admin.get(`/admin/contacts?q=${encodeURIComponent(word)}`)).text;
  const contactTabs = tabLinks(contactsPage);
  t.check('the contact list tabs keep the search', contactTabs.length === 2 && contactTabs.every(([, href]) => decode(href).includes(`q=${encodeURIComponent(word)}`)), contactTabs.map((m) => m[1]).join(' '));

  // ---- two other lists that share the same partial
  const entries = (await admin.get('/admin/entries?q=water&tab=pending')).text;
  const entryTabs = tabLinks(entries);
  t.check('Field Entries: its tabs keep the search', entryTabs.length === 3 && entryTabs.every(([, href]) => decode(href).includes('q=water')), entryTabs.map((m) => m[1]).join(' '));
  t.check('Field Entries: a tab link still opens', (await admin.get(decode(entryTabs[1][1]))).status === 200);
  const users = (await admin.get('/admin/users?q=mele&tab=users')).text;
  const userTabs = tabLinks(users);
  t.check('Users & Access: its tabs keep the search', userTabs.length >= 2 && userTabs.every(([, href]) => decode(href).includes('q=mele')), userTabs.map((m) => m[1]).join(' '));
  for (const [, href, label] of userTabs) t.check(`Users & Access: the "${label.trim()}" tab opens`, (await admin.get(decode(href))).status === 200);
  // With no search and no filter nothing extra is added to the links.
  const plain = tabLinks((await admin.get('/admin/inquiries?tab=all')).text);
  t.check('with no search the tab links stay short', plain.every(([, href]) => decode(href).split('&').length <= 2), plain.map((m) => m[1]).join(' '));
});
