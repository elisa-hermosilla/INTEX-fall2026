// CRM-10: "Export CSV" offers two choices, each with its row count:
//   Export this view (N contacts)    what is on screen: tab, search and filters
//   Export all contacts (N contacts) every contact, including staff-added ones
//                                    with no inquiry; archived and erased left out
// Both are admin-only, use the same columns, and write an audit entry that says
// which choice was used. The counts are checked against the rows of the files
// and against plain SQL.

const t = require('./lib')(__filename);

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  const editor = client();
  await signIn(admin, 'admin.demo@example.org');
  await signIn(editor, 'editor.demo@example.org');
  const decode = (s) => s.replace(/&amp;/g, '&');
  const num = (s) => Number(String(s).replace(/,/g, ''));

  // A staff-added contact with no inquiry, and one that will be archived.
  const statusNew = (await sql(`select id from crm.contact_status where code = 'new'`))[0].id;
  const [{ id: noInquiry }] = await sql(`insert into crm.contact (first_name, last_name, email, contact_status_id, created_by) values ('Staff', 'Added', 'staff.added@example.org', ?, (select id from core.staff_user order by id limit 1)) returning id`, [statusNew]);

  const choices = async (query) => {
    const page = (await admin.get(`/admin/inquiries/export${query}`)).text;
    const view = page.match(/href="([^"]+)"[^>]*>Export This View \(([0-9,]+) contacts?\)</);
    const all = page.match(/href="([^"]+)"[^>]*>Export All Contacts \(([0-9,]+) contacts?\)</);
    return { page, view: view && { href: decode(view[1]), n: num(view[2]) }, all: all && { href: decode(all[1]), n: num(all[2]) } };
  };
  const csv = async (href) => {
    const res = await admin.get(href);
    return { status: res.status, rows: parseCsv(res.text), text: res.text };
  };

  // ---- the page that offers the choices (it is also what a browser without JavaScript gets)
  const inbox = (await admin.get('/admin/inquiries')).text;
  t.check('the inbox Export CSV button opens the choice page (a link, with data-modal for the pop-up)', /href="\/admin\/inquiries\/export\?[^"]*"\s+data-modal>/.test(inbox) || /data-modal[^>]*href="\/admin\/inquiries\/export/.test(inbox));
  const base = await choices('?from=inquiries&tab=all');
  t.check('the choice page shows both choices with counts, as two links', Boolean(base.view && base.all), `${base.view && base.view.n} / ${base.all && base.all.n}`);

  // ---- "all": every contact not archived or erased, including the one with no inquiry
  const [{ n: sqlAll }] = await sql(`select count(*)::int n from crm.contact where archived_at is null and erased_at is null`);
  t.check('Export all: the count equals the contacts that are not archived or erased', base.all.n === sqlAll, `${base.all.n} vs ${sqlAll}`);
  const allFile = await csv(base.all.href);
  t.check('Export all: the file has exactly that many rows', allFile.rows.length - 1 === base.all.n, `${allFile.rows.length - 1}`);
  t.check('Export all: it includes a staff-added contact with no inquiry', allFile.text.includes('staff.added@example.org'));
  const header = allFile.rows[0].join('|');

  // ---- "view": exactly what is on screen, for several tabs, searches and filters
  const word = (await sql(`select lower(c.first_name) w from crm.inquiry i join crm.contact c on c.id = i.contact_id where c.archived_at is null and c.erased_at is null order by i.id limit 1`))[0].w;
  const views = ['?from=inquiries&tab=mine', '?from=inquiries&tab=unassigned', '?from=inquiries&tab=all', `?from=inquiries&tab=all&q=${encodeURIComponent(word)}`, '?from=inquiries&tab=all&show=overdue', '?from=inquiries&tab=all&show=open', '?from=contacts&tab=active', '?from=contacts&tab=archived', `?from=contacts&tab=active&q=${encodeURIComponent(word)}`];
  let seenDifferent = false;
  for (const query of views) {
    const c = await choices(query);
    const f = await csv(c.view.href);
    t.check(`Export this view ${query}: the count (${c.view.n}) equals the rows of the file`, f.status === 200 && f.rows.length - 1 === c.view.n, `${f.rows.length - 1}`);
    t.check(`Export this view ${query}: same columns as Export all`, f.rows[0].join('|') === header);
    if (c.view.n !== c.all.n) seenDifferent = true;
  }
  t.check('some views are smaller than "all" (the view really follows the screen)', seenDifferent);

  // The view of the Assigned to Me tab, against SQL: contacts with an open inquiry that I own.
  const me = (await sql(`select id from core.staff_user where email = 'admin.demo@example.org'`))[0].id;
  const mine = await choices('?from=inquiries&tab=mine');
  const [{ n: sqlMine }] = await sql(`select count(distinct c.id)::int n from crm.inquiry i join crm.contact c on c.id = i.contact_id join crm.contact_status s on s.id = c.contact_status_id
    where not i.is_spam and c.archived_at is null and c.erased_at is null and c.owner_user_id = ? and s.code in ('new','contacted','in_conversation')`, [me]);
  t.check('Export this view (Assigned to Me) equals the contacts of those inquiries in SQL', mine.view.n === sqlMine, `${mine.view.n} vs ${sqlMine}`);
  const inboxOnly = await choices('?from=inquiries&tab=all');
  t.check('a view taken from the inbox leaves out the contact who sent no inquiry', !(await csv(inboxOnly.view.href)).text.includes('staff.added@example.org'));

  // ---- archived and erased are left out of "all"
  await admin.submit(`/admin/contacts/${noInquiry}/archive`, {}, `/admin/contacts/${noInquiry}`);
  const afterArchive = await choices('?from=inquiries&tab=all');
  t.check('after archiving a contact, Export all counts one fewer', afterArchive.all.n === base.all.n - 1, `${afterArchive.all.n} vs ${base.all.n - 1}`);
  t.check('...and the archived contact is not in the file', !(await csv(afterArchive.all.href)).text.includes('staff.added@example.org'));

  // ---- audit entries name the choice
  const logged = await sql(`select summary, changes from core.audit_log where action = 'export_csv' order by id`);
  const choicesLogged = logged.map((r) => (typeof r.changes === 'string' ? JSON.parse(r.changes) : r.changes).choice);
  t.check('every export wrote an audit entry', logged.length >= views.length + 3, String(logged.length));
  t.check('the audit entries say which choice was used ("view" and "all")', choicesLogged.includes('view') && choicesLogged.includes('all') && choicesLogged.every((c) => c === 'view' || c === 'all'), [...new Set(choicesLogged)].join(','));
  t.check('the audit summary names it too', logged.some((r) => r.summary.includes('all contacts')) && logged.some((r) => r.summary.includes('this view')));

  // ---- admin only
  const denied = await Promise.all([editor.get('/admin/inquiries/export?from=inquiries'), editor.get(base.all.href), editor.get(base.view.href)]);
  t.check('an editor cannot open the choice page or either file', denied.every((r) => r.status === 403), denied.map((r) => r.status).join(','));
  t.check('an editor does not see the Export CSV button', !(await editor.get('/admin/inquiries')).text.includes('Export CSV'));
  t.check('an unknown choice is a 400, not a 500', (await admin.get('/admin/inquiries/export.csv?scope=everything')).status === 400);
});
