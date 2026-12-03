// v0.6: Manage Staff, assigning field staff from a project.
//
//   - admin only (editor and viewer get 403, GET and POST)
//   - the checklist lists active Field staff only, ticks the assigned, and shows
//     a deactivated assignee as "(deactivated)"
//   - someone who is not field staff (or not active and not assigned) is refused
//   - add and remove in one save; one audit entry with names; none when nothing changed
//   - the project page and the Projects list show the new staff
//   - the old hint is gone; 3 clicks in the browser from the page and from the details pop-up
//   - the user edit page still adds and removes projects (shared function)

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, launch, base, helpers, PASSWORD }) => {
  const admin = client();
  const editor = client();
  const viewer = client();
  await signIn(admin, 'admin.demo@example.org');
  await signIn(editor, 'editor.demo@example.org');
  await signIn(viewer, 'viewer.demo@example.org');

  const idOf = async (email) => (await sql(`select id from core.staff_user where email = ?`, [email]))[0].id;
  const field1 = await idOf('field.demo@example.org');
  const field2 = await idOf('field2.demo@example.org');
  const editorId = await idOf('editor.demo@example.org');
  const roleField = (await sql(`select id from core.role where code = 'field_staff'`))[0].id;

  // A deactivated field worker who is still assigned, and a fresh project with nobody on it.
  const [{ id: ghost }] = await sql(`insert into core.staff_user (first_name, last_name, email, password_hash, is_active) values ('Zed', 'Ghost', 'zed.ghost@example.org', 'x', false) returning id`);
  await sql(`insert into core.user_role (user_id, role_id) values (?, ?)`, [ghost, roleField]);
  const proto = (await sql(`select * from core.project where is_active order by id limit 1`))[0];
  const [{ id: pid, name: pname }] = await sql(
    `insert into core.project (name, slug, project_type_id, pillar_id, province_id, description, is_active) values ('Staff Test Project', 'staff-test-project', ?, ?, ?, 'x', true) returning id, name`,
    [proto.project_type_id, proto.pillar_id, proto.province_id]
  );
  await sql(`insert into core.user_assignment (user_id, project_id) values (?, ?), (?, ?)`, [field1, pid, ghost, pid]);
  const assigned = async () => (await sql(`select user_id from core.user_assignment where project_id = ? order by user_id`, [pid])).map((r) => r.user_id);
  const audits = async () => sql(`select summary, changes from core.audit_log where table_name = 'project' and record_id = ? and summary = 'Assigned staff changed' order by id`, [String(pid)]);
  const page = `/admin/projects/${pid}/staff`;

  // ------------------------------------------------------------------ permission
  t.check('an editor cannot open Manage Staff (403)', (await editor.get(page)).status === 403);
  t.check('a viewer cannot open Manage Staff (403)', (await viewer.get(page)).status === 403);
  t.check('an editor cannot post it (403)', (await editor.submit(page, { users: String(field2) }, '/admin/projects')).status === 403);
  t.check('a viewer cannot post it (403)', (await viewer.submit(page, { users: String(field2) }, '/admin/projects')).status === 403);
  t.check('...and nothing changed', (await assigned()).join() === [field1, ghost].sort((a, b) => a - b).join());
  const editorView = (await editor.get(`/admin/projects/${pid}`)).text;
  t.check('the project page shows an editor no Manage Staff button', !editorView.includes('Manage Staff'));
  t.check('...and the old hint about Users & Access is gone for everyone', !(await admin.get(`/admin/projects/${pid}`)).text.includes('Assign people on their page'));

  // ------------------------------------------------------------------ the checklist
  const form = (await admin.get(page)).text;
  const box = (id) => new RegExp(`name="users" value="${id}"( checked)?`).exec(form);
  t.check('the form lists an active field worker, ticked when assigned', box(field1) && box(field1)[1] === ' checked');
  t.check('...an active field worker who is not assigned, unticked', box(field2) && !box(field2)[1]);
  t.check('...and the deactivated assignee, marked "(deactivated)" and ticked', box(ghost) && box(ghost)[1] === ' checked' && form.includes('Zed Ghost (deactivated)'));
  t.check('...but not an editor who is not field staff', !box(editorId));
  t.check('the two hints are there', form.includes('Only people with the Field staff role are listed. Add the role on their user page.') && form.includes('Removing someone takes this project out of their field app at the next sync. Entries they already recorded are kept.'));
  t.check('the button shows on the project page for an admin', (await admin.get(`/admin/projects/${pid}`)).text.includes('Manage Staff'));

  // ------------------------------------------------------------------ refused
  const refused = await admin.submit(page, { users: String(editorId) }, page);
  t.check('a user who is not field staff is refused with a field message (400)', refused.status === 400 && refused.text.includes('Choose people from the list.'), String(refused.status));
  t.check('...and nothing changed', (await assigned()).join() === [field1, ghost].sort((a, b) => a - b).join());
  // A deactivated person who is not assigned is not offered either.
  const [{ id: gone }] = await sql(`insert into core.staff_user (first_name, last_name, email, password_hash, is_active) values ('Old', 'Hand', 'old.hand@example.org', 'x', false) returning id`);
  await sql(`insert into core.user_role (user_id, role_id) values (?, ?)`, [gone, roleField]);
  t.check('a deactivated person who is not assigned is refused', (await admin.submit(page, { users: String(gone) }, page)).status === 400);
  t.check('a made-up id is refused, not a 500', (await admin.submit(page, { users: 'abc' }, page)).status === 400);

  // ------------------------------------------------------------------ no change: no audit entry
  const same = await admin.submit(page, { users: [String(field1)] }, page);
  // Not sent: ghost (deactivated, assigned) is dropped by leaving it out, so use a real "no change" below.
  t.check('(setup) leaving the deactivated assignee out removes them', same.status === 302 && (await assigned()).join() === String(field1));
  const afterRemoveAudits = (await audits()).length;
  t.check('...and that change was audited once', afterRemoveAudits === 1);
  const nochange = await admin.submit(page, { users: String(field1), back: `/admin/projects/${pid}` }, page);
  t.check('saving with no differences redirects back', nochange.status === 302 && nochange.location === `/admin/projects/${pid}`, String(nochange.location));
  t.check('...with no new audit entry', (await audits()).length === afterRemoveAudits);

  // ------------------------------------------------------------------ add and remove in one save
  const saved = await admin.submit(page, { users: String(field2), back: '/admin/projects?tab=projects' }, page);
  t.check('add one and remove one in the same save', saved.status === 302 && (await assigned()).join() === String(field2), (await assigned()).join());
  t.check('...and it returns to where the admin came from', saved.location === '/admin/projects?tab=projects', String(saved.location));
  const nameOf = async (id) => (await sql(`select first_name || ' ' || last_name as n from core.staff_user where id = ?`, [id]))[0].n;
  const f1Name = await nameOf(field1);
  const f2Name = await nameOf(field2);
  const log = await audits();
  const entry = log[log.length - 1];
  const names = JSON.stringify(entry.changes);
  t.check('one audit entry on the project holds the names added and removed', log.length === afterRemoveAudits + 1 && entry.changes.added.length === 1 && entry.changes.removed.length === 1 && entry.changes.added[0] === f2Name && entry.changes.removed[0] === f1Name, names);
  const landing = (await admin.get('/admin/projects?tab=projects')).text;
  t.check('a success message names the changes', /Assigned staff updated: added [^;<]+; removed [^<]+\./.test(landing), (landing.match(/Assigned staff updated[^<]*/) || [''])[0]);
  const f2 = (await sql(`select first_name || ' ' || last_name as n from core.staff_user where id = ?`, [field2]))[0].n;
  const shown = (await admin.get(`/admin/projects/${pid}`)).text;
  t.check('the project page now lists the new person under Assigned staff', shown.includes(f2));
  t.check('the Projects list staff column shows them too', (await admin.get('/admin/projects?tab=projects&q=Staff+Test')).text.includes(f2));

  // A repeat of the same form (double click) acts once.
  const token = (form.match(/name="_once" value="([^"]*)"/) || [])[1];
  const before = (await audits()).length;
  const csrf = await admin.token(page);
  const send = () => admin.send('POST', page, { form: { _csrf: csrf, _once: token, users: String(field1) } });
  await send();
  await send();
  t.check('the same form sent twice is saved once', (await audits()).length === before + 1);
  await admin.submit(page, { users: String(field2) }, page); // back to field2 only

  // ------------------------------------------------------------------ the user's page still works (shared function)
  const worker = await idOf('field.demo@example.org');
  const userPage = `/admin/users/${worker}`;
  const w = (await sql(`select first_name, last_name, email from core.staff_user where id = ?`, [worker]))[0];
  const rows = (await sql(`select project_id from core.user_assignment where user_id = ? order by project_id`, [worker])).map((r) => r.project_id);
  const basePairs = { first_name: w.first_name, last_name: w.last_name, email: w.email, preferred_language: 'en', roles: String(roleField) };
  const keep = rows.filter((p) => p !== pid);
  const save = async (projects) => {
    const body = new URLSearchParams({ _csrf: await admin.token(userPage), ...basePairs });
    projects.forEach((p) => body.append('projects', String(p)));
    return admin.send('POST', userPage, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  };
  t.check('the user page adds a project', (await save([...keep, pid])).status === 302 && (await assigned()).includes(worker));
  t.check('...and removes it again', (await save(keep)).status === 302 && !(await assigned()).includes(worker));
  t.check('...leaving their other projects alone', (await sql(`select project_id from core.user_assignment where user_id = ? order by project_id`, [worker])).map((r) => r.project_id).join() === keep.join());

  // ------------------------------------------------------------------ 3 clicks in the browser
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const pageB = await context.newPage();
  await helpers.signIn(pageB, base, 'admin.demo@example.org', PASSWORD);

  // From the project page: Manage Staff, tick, Save.
  await pageB.goto(`${base}/admin/projects/${pid}`);
  await pageB.click('a:has-text("Manage Staff")');
  await pageB.waitForSelector('#admin-modal[open] input[name="users"]');
  const hasSearch = await pageB.locator('#admin-modal [data-picker-search]').isVisible();
  t.check('Manage Staff opens as a pop-up with the search box', hasSearch);
  await pageB.check(`#admin-modal input[name="users"][value="${field1}"]`);
  await Promise.all([pageB.waitForNavigation(), pageB.click('#admin-modal button[type=submit]')]);
  t.check('from the project page: 3 clicks add the person and return to the page', pageB.url().endsWith(`/admin/projects/${pid}`) && (await assigned()).includes(field1));
  t.check('...with the success message on the page', (await pageB.locator('body').innerText()).includes('Assigned staff updated: added'));

  // From the details pop-up on the list.
  await pageB.goto(`${base}/admin/projects?tab=projects&q=Staff+Test`);
  await pageB.click(`a[data-open-dialog="project-${pid}"]`);
  await pageB.click(`#project-${pid} a:has-text("Manage Staff")`);
  await pageB.waitForSelector('#admin-modal[open] input[name="users"]');
  await pageB.uncheck(`#admin-modal input[name="users"][value="${field1}"]`);
  await Promise.all([pageB.waitForNavigation(), pageB.click('#admin-modal button[type=submit]')]);
  t.check('from the details pop-up: Manage Staff, untick, Save removes the person and returns to the list', pageB.url().includes('/admin/projects') && !(await assigned()).includes(field1));
  await context.close();

  // Without JavaScript the same form is an ordinary page.
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const noJs = await plain.newPage();
  await helpers.signIn(noJs, base, 'admin.demo@example.org', PASSWORD);
  await noJs.goto(`${base}/admin/projects/${pid}`);
  await noJs.click('a:has-text("Manage Staff")');
  await noJs.waitForLoadState('load');
  t.check('without JavaScript Manage Staff is an ordinary page with the checkboxes', noJs.url().includes('/staff') && (await noJs.locator('input[name=users]').count()) >= 2);
  await noJs.check(`input[name=users][value="${field1}"]`);
  await Promise.all([noJs.waitForNavigation(), noJs.click('form[action$="/staff"] button[type=submit]')]);
  t.check('...and saving works and returns to the project', noJs.url().endsWith(`/admin/projects/${pid}`) && (await assigned()).includes(field1));
  await plain.close();
});
