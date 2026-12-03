// Users & Access: the user form and its neighbours.
//
//   SITE-07 / CRM-03  a user's assignment to a deactivated project is shown as
//                     "[name] (deactivated)" and kept on save unless removed
//   SITE-09           the admin-site Invite User form does not offer Field staff
//   SITE-08           the audit log holds role and project names, not ids
//   ERR-04            lengths, role ids and project ids are checked, with a
//                     message on the field (never a 500)
//   AUTH-02           a "Locked" badge and an Unlock button (audit logged)
//   Phase 5           invite user and "send set-password link" act once per
//                     form; two reset requests at once leave one working link

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, knex }) => {
  const h = require('./accounts-helpers')({ knex, sql });
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const csrf = () => admin.token('/admin/users');
  const post = async (url, pairs) => {
    const body = new URLSearchParams(pairs);
    body.set('_csrf', await csrf());
    return admin.send('POST', url, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  };
  const role = { field: await h.roleId('field_staff'), viewer: await h.roleId('viewer') };
  const worker = await h.userByEmail('field.demo@example.org');
  const base = [['first_name', worker.first_name], ['last_name', worker.last_name], ['email', worker.email], ['preferred_language', 'en'], ['roles', String(role.field)]];
  const assigned = async () => (await sql('select project_id from core.user_assignment where user_id = ? order by project_id', [worker.id])).map((r) => r.project_id);

  // ---------------------------------------------------------------- SITE-07
  const projects = await sql('select id, name from core.project where is_active order by id limit 3');
  await sql('delete from core.user_assignment where user_id = ?', [worker.id]);
  for (const p of projects.slice(0, 2)) await sql('insert into core.user_assignment (user_id, project_id) values (?, ?)', [worker.id, p.id]);
  const [gone, kept, extra] = projects;
  await sql('update core.project set is_active = false where id = ?', [gone.id]);

  const page = await admin.get(`/admin/users/${worker.id}`);
  const escaped = (s) => s.replace(/&/g, '&amp;').replace(/'/g, '&#39;');
  t.check('the form shows the deactivated project as "[name] (deactivated)"', page.text.includes(`${escaped(gone.name)} (deactivated)`));
  t.check('...with its box checked', new RegExp(`name="projects" value="${gone.id}" checked`).test(page.text));

  // Saving the form exactly as shown (what a browser sends: the checked boxes).
  const asShown = await post(`/admin/users/${worker.id}`, [...base, ['projects', String(gone.id)], ['projects', String(kept.id)]]);
  t.check('saving the form keeps the deactivated assignment', asShown.status === 302 && (await assigned()).includes(gone.id), JSON.stringify(await assigned()));
  // Adding another project must not drop it either.
  await post(`/admin/users/${worker.id}`, [...base, ['projects', String(gone.id)], ['projects', String(kept.id)], ['projects', String(extra.id)]]);
  t.check('adding a project keeps it too', (await assigned()).length === 3, JSON.stringify(await assigned()));
  const list = await admin.get('/admin/users');
  t.check('the users list names it as deactivated', list.text.includes(`${escaped(gone.name)} (deactivated)`));
  const audit = (await sql(`select changes from core.audit_log where table_name = 'staff_user' and record_id = ? and action = 'update' order by id desc limit 1`, [String(worker.id)]))[0];
  t.check('the audit log holds project names, not ids (SITE-08)', JSON.stringify(audit.changes).includes(extra.name) && !/\[\[\d/.test(JSON.stringify(audit.changes.projects)), JSON.stringify(audit.changes));

  // Removing it on purpose works, and then it is no longer offered.
  await post(`/admin/users/${worker.id}`, [...base, ['projects', String(kept.id)], ['projects', String(extra.id)]]);
  t.check('unchecking the deactivated project removes it', !(await assigned()).includes(gone.id));
  const after = await admin.get(`/admin/users/${worker.id}`);
  t.check('a deactivated project is not offered as a new choice', !after.text.includes(`name="projects" value="${gone.id}"`));
  const again = await post(`/admin/users/${worker.id}`, [...base, ['projects', String(gone.id)]]);
  t.check('...and posting it anyway is refused with a message on the field', again.status === 400 && again.text.includes('Choose projects from the list') && !(await assigned()).includes(gone.id), String(again.status));
  t.check('the invite form does not offer it either', !(await admin.get('/admin/users/new?role=field_staff')).text.includes(`name="projects" value="${gone.id}"`));

  // Role names in the audit log.
  await post(`/admin/users/${worker.id}`, [...base, ['roles', String(role.viewer)], ['projects', String(kept.id)], ['projects', String(extra.id)]]);
  const roleAudit = (await sql(`select changes from core.audit_log where table_name = 'staff_user' and record_id = ? and action = 'update' order by id desc limit 1`, [String(worker.id)]))[0];
  t.check('the audit log holds role names, not ids (SITE-08)', JSON.stringify(roleAudit.changes.roles) === JSON.stringify([['Field staff'], ['Viewer', 'Field staff']]) || JSON.stringify(roleAudit.changes.roles).includes('Viewer'), JSON.stringify(roleAudit.changes.roles));

  // ---------------------------------------------------------------- SITE-09
  const adminInvite = await admin.get('/admin/users/new?role=viewer');
  const fieldInvite = await admin.get('/admin/users/new?role=field_staff');
  const offersField = (text) => new RegExp(`name="roles" value="${role.field}"`).test(text);
  t.check('the admin-site invite does not offer the Field staff role', !offersField(adminInvite.text) && !adminInvite.text.includes('name="projects"'));
  t.check('the field staff invite offers it, with the project picker and app language', offersField(fieldInvite.text) && fieldInvite.text.includes('name="projects"') && fieldInvite.text.includes('name="preferred_language"'));

  // ---------------------------------------------------------------- ERR-04
  const count = async () => (await sql('select count(*)::int n from core.staff_user'))[0].n;
  const users = await count();
  const invite = (pairs) => post('/admin/users', [['first_name', 'Err'], ['last_name', 'Four'], ['email', 'err.four@example.org'], ['setup', 'invite'], ...pairs]);
  const longName = await post('/admin/users', [['first_name', 'x'.repeat(101)], ['last_name', 'Four'], ['email', 'err.four@example.org'], ['setup', 'invite'], ['roles', String(role.viewer)]]);
  t.check('a name over 100 characters gets a message naming the limit', longName.status === 400 && longName.text.includes('under 100 characters'), String(longName.status));
  t.check('...in the shared error pattern (one-line summary, aria-invalid, "Error:" title)', longName.text.includes('data-error-summary') && longName.text.includes('class="form-error-line"') && /id="first_name"[^>]*aria-invalid="true"/.test(longName.text) && /<title>Error: /.test(longName.text));
  const badRole = await invite([['roles', '9999']]);
  t.check('a role id that does not exist gets a field message', badRole.status === 400 && badRole.text.includes('Choose roles from the list'), String(badRole.status));
  const hexRole = await invite([['roles', '0x1']]);
  t.check('a role id in another notation is refused', hexRole.status === 400, String(hexRole.status));
  const badProject = await invite([['roles', String(role.field)], ['projects', '99999999999']]);
  t.check('an unknown project gets a field message', badProject.status === 400 && badProject.text.includes('Choose projects from the list'), String(badProject.status));
  const badEmail = await post('/admin/users', [['first_name', 'Err'], ['last_name', 'Four'], ['email', 'not an address'], ['setup', 'invite'], ['roles', String(role.viewer)]]);
  t.check('a bad email gets a field message', badEmail.status === 400 && /id="email"[^>]*aria-invalid="true"/.test(badEmail.text), String(badEmail.status));
  t.check('none of those created an account', (await count()) === users);
  const twice = await invite([['roles', String(role.viewer)], ['roles', String(role.viewer)]]);
  const made = await h.userByEmail('err.four@example.org');
  t.check('the same role twice is saved once, not a 500', twice.status === 302 && Boolean(made) && (await sql('select count(*)::int n from core.user_role where user_id = ?', [made.id]))[0].n === 1, String(twice.status));
  const clash = await post('/admin/users', [['first_name', 'Err'], ['last_name', 'Again'], ['email', 'ERR.FOUR@example.org'], ['setup', 'invite'], ['roles', String(role.viewer)]]);
  t.check('an email already in use gets a field message', clash.status === 400 && clash.text.includes('already uses this email'), String(clash.status));

  // ---------------------------------------------------------------- submit once
  const onceOf = async (url) => ((await admin.get(url)).text.match(/name="_once" value="([^"]+)"/) || [])[1];
  const once = await onceOf('/admin/users/new?role=viewer');
  const form = [['first_name', 'Once'], ['last_name', 'Only'], ['email', 'once.only@example.org'], ['setup', 'invite'], ['roles', String(role.viewer)], ['_once', once]];
  const [s1, s2] = await Promise.all([post('/admin/users', form), post('/admin/users', form)]);
  const s3 = await post('/admin/users', form);
  t.check('the invite form sent three times creates one account', (await sql(`select count(*)::int n from core.staff_user where email = 'once.only@example.org'`))[0].n === 1 && [s1, s2, s3].every((r) => r.status === 302 || r.status === 303), [s1, s2, s3].map((r) => r.status).join(','));
  t.check('...and sends one invite email', (await h.countEmails('once.only@example.org', 'invite')) === 1, String(await h.countEmails('once.only@example.org', 'invite')));

  const onceUser = await h.userByEmail('once.only@example.org');
  const linkOnce = await onceOf(`/admin/users/${onceUser.id}`);
  t.check('the "send set-password link" form carries a one-time token', Boolean(linkOnce));
  const [l1, l2] = await Promise.all([post(`/admin/users/${onceUser.id}/invite`, [['_once', linkOnce]]), post(`/admin/users/${onceUser.id}/invite`, [['_once', linkOnce]])]);
  t.check('"send set-password link" sent twice emails one link', (await h.countEmails('once.only@example.org', 'invite')) === 2 && [l1, l2].every((r) => r.status === 302 || r.status === 303), `${await h.countEmails('once.only@example.org', 'invite')} emails`);

  // ---------------------------------------------------------------- AUTH-02
  await sql(`update core.staff_user set failed_sign_ins = 5, failed_since = now(), locked_until = now() + interval '15 minutes' where id = ?`, [worker.id]);
  const lockedList = await admin.get('/admin/users');
  t.check('the users list shows a Locked badge', />Locked</.test(lockedList.text));
  const lockedPage = await admin.get(`/admin/users/${worker.id}`);
  t.check('the user page shows the lock and an Unlock button', />Locked</.test(lockedPage.text) && lockedPage.text.includes(`/admin/users/${worker.id}/unlock`));
  const unlock = await post(`/admin/users/${worker.id}/unlock`, []);
  const unlocked = await h.userByEmail('field.demo@example.org');
  t.check('Unlock lifts the lock', unlock.status === 302 && unlocked.locked_until === null && unlocked.failed_sign_ins === 0, String(unlock.status));
  t.check('...and is in the audit log', (await sql(`select count(*)::int n from core.audit_log where action = 'unlock' and record_id = ?`, [String(worker.id)]))[0].n === 1);
  t.check('the badge is gone', !/>Locked</.test((await admin.get(`/admin/users/${worker.id}`)).text));

  // ---------------------------------------------------------------- password reset race (Phase 5)
  const EMAIL = 'editor.demo@example.org';
  const editor = await h.userByEmail(EMAIL);
  const a = client();
  const b = client();
  const [ta, tb] = [await a.token('/forgot-password'), await b.token('/forgot-password')];
  await Promise.all([a.post('/forgot-password', { email: EMAIL, _csrf: ta }), b.post('/forgot-password', { email: EMAIL, _csrf: tb })]);
  await h.sleep(800);
  const links = await sql(`select count(*)::int total, count(*) filter (where used_at is null and expires_at > now())::int working from core.user_invite where user_id = ? and purpose = 'reset'`, [editor.id]);
  t.check('two reset requests at the same moment leave one working link', links[0].total === 2 && links[0].working === 1, JSON.stringify(links[0]));
});
