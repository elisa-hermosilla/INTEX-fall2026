// SEC-09: someone given "Manage users and roles" must not be able to make
// themselves an Admin or leave SR&C with no Admin.
//
//   - only an Admin can give or remove the Admin role, change what roles may
//     do, or change an Admin's account at all;
//   - nobody can change their own roles;
//   - no change may leave no active Admin (even two admins acting at once);
//   - a roles form that would clear every permission of a role needs a
//     confirm field.
//
// On the old code an Editor with the permission checked Admin on their own
// account, and a roles form with nothing checked wiped three roles at once.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, knex }) => {
  const h = require('./accounts-helpers')({ knex, sql });
  const role = { admin: await h.roleId('admin'), editor: await h.roleId('editor'), viewer: await h.roleId('viewer') };
  const ids = {
    admin: (await h.userByEmail('admin.demo@example.org')).id,
    editor: (await h.userByEmail('editor.demo@example.org')).id,
    viewer: (await h.userByEmail('viewer.demo@example.org')).id,
  };
  const rolesOf = async (userId) => (await sql('select r.code from core.user_role ur join core.role r on r.id = ur.role_id where ur.user_id = ? order by r.code', [userId])).map((r) => r.code).join(',');
  const formFor = async (userId, roles) => {
    const u = (await sql('select first_name, last_name, email from core.staff_user where id = ?', [userId]))[0];
    return new URLSearchParams([['first_name', u.first_name], ['last_name', u.last_name], ['email', u.email], ...roles.map((r) => ['roles', String(r)])]);
  };
  const post = async (c, url, params) => {
    const body = new URLSearchParams(params);
    body.set('_csrf', await c.token('/admin/users'));
    return c.send('POST', url, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  };

  // The setup the finding describes: Editor is given "Manage users and roles".
  await sql(`update core.role set can_manage_users = true where code = 'editor'`);
  const editor = client();
  await signIn(editor, 'editor.demo@example.org');
  t.check('the editor can open Users & Access', (await editor.get('/admin/users')).status === 200);

  // --- the editor tries to become an Admin
  const self = await post(editor, `/admin/users/${ids.editor}`, await formFor(ids.editor, [role.editor, role.admin]));
  t.check('checking Admin on your own account is refused', self.status === 400 && self.text.includes('cannot change your own roles') && (await rolesOf(ids.editor)) === 'editor', `${self.status} ${await rolesOf(ids.editor)}`);
  const other = await post(editor, `/admin/users/${ids.viewer}`, await formFor(ids.viewer, [role.viewer, role.admin]));
  t.check('a non-Admin cannot give someone else the Admin role', other.status === 400 && other.text.includes('Only an Admin') && (await rolesOf(ids.viewer)) === 'viewer', `${other.status}`);
  const made = await post(editor, '/admin/users', [['first_name', 'New'], ['last_name', 'Admin'], ['email', 'new.admin@example.org'], ['roles', String(role.admin)], ['setup', 'invite']]);
  t.check('...or create a new Admin', made.status === 400 && !(await h.userByEmail('new.admin@example.org')), String(made.status));

  // --- the editor tries to remove or take over the Admin
  const before = await rolesOf(ids.admin);
  const demote = await post(editor, `/admin/users/${ids.admin}`, await formFor(ids.admin, [role.viewer]));
  t.check("a non-Admin cannot change an Admin's account", demote.status === 403 && (await rolesOf(ids.admin)) === before, String(demote.status));
  t.check('...or open it', (await editor.get(`/admin/users/${ids.admin}`)).status === 403);
  const off = await post(editor, `/admin/users/${ids.admin}/active`, [['active', '0']]);
  t.check('...or deactivate it', off.status === 403 && (await h.userByEmail('admin.demo@example.org')).is_active === true, String(off.status));
  const invites = await h.countEmails('admin.demo@example.org', 'invite');
  const link = await post(editor, `/admin/users/${ids.admin}/invite`, []);
  t.check('...or send it a set-password link', link.status === 403 && (await h.countEmails('admin.demo@example.org', 'invite')) === invites, String(link.status));

  // --- role permissions
  const perms = async () => JSON.stringify(await sql('select code, can_edit_crm, can_review_entries, can_publish, can_export, can_manage_users from core.role order by id'));
  const permsBefore = await perms();
  const rolesPost = await post(editor, '/admin/roles', [[`${role.viewer}_can_manage_users`, '1'], [`${role.editor}_can_manage_users`, '1']]);
  t.check('a non-Admin cannot change role permissions', rolesPost.status === 403 && (await perms()) === permsBefore, String(rolesPost.status));

  // --- an ordinary change by the editor still works
  const fine = await post(editor, `/admin/users/${ids.viewer}`, await formFor(ids.viewer, [role.viewer, role.editor]));
  t.check('the editor can still change roles other than Admin', fine.status === 302 && (await rolesOf(ids.viewer)) === 'editor,viewer', `${fine.status} ${await rolesOf(ids.viewer)}`);

  // --- an Admin cannot change their own roles either
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const own = await post(admin, `/admin/users/${ids.admin}`, await formFor(ids.admin, [role.viewer]));
  t.check('an Admin cannot drop their own Admin role', own.status === 400 && (await rolesOf(ids.admin)) === before, String(own.status));
  const ownSame = await post(admin, `/admin/users/${ids.admin}`, new URLSearchParams([...(await formFor(ids.admin, [])).entries()]));
  t.check('saving your own account without role boxes keeps your roles', ownSame.status === 302 && (await rolesOf(ids.admin)) === before, `${ownSame.status}`);

  // --- "no active Admin": two admins demote each other at the same moment
  // Exactly two Admins for this part: the two demo accounts used below.
  await sql('delete from core.user_role where role_id = ? and user_id <> ?', [role.admin, ids.admin]);
  await sql('insert into core.user_role (user_id, role_id) values (?, ?)', [ids.viewer, role.admin]);
  const second = client();
  await signIn(second, 'viewer.demo@example.org');
  const [a, b] = await Promise.all([
    post(admin, `/admin/users/${ids.viewer}`, await formFor(ids.viewer, [role.viewer])),
    post(second, `/admin/users/${ids.admin}`, await formFor(ids.admin, [role.viewer])),
  ]);
  const admins = (await sql(`select count(*)::int n from core.user_role ur join core.role r on r.id = ur.role_id join core.staff_user u on u.id = ur.user_id where r.code = 'admin' and u.is_active`))[0].n;
  t.check('two admins demoting each other at once: an Admin remains', admins >= 1, `${admins} admins, answers ${a.status} ${a.location} and ${b.status} ${b.location}`);
  t.check('...exactly one of the two changes was saved', admins === 1 && [a, b].filter((r) => r.status === 302).length === 1, `${a.status} ${b.status}`);
  const loser = a.status === 302 ? b : a;
  t.check('...and the other was refused (told why, or no longer allowed)', (loser.status === 400 && loser.text.includes('no active Admin')) || loser.status === 403, String(loser.status));

  // --- the last admin cannot be deactivated by a race either: straight check of the rule
  const lastAdmin = (await sql(`select u.id, u.email from core.user_role ur join core.role r on r.id = ur.role_id join core.staff_user u on u.id = ur.user_id where r.code = 'admin' and u.is_active`))[0];
  const actor = lastAdmin.id === ids.admin ? admin : second;
  const selfOff = await post(actor, `/admin/users/${lastAdmin.id}/active`, [['active', '0']]);
  t.check('the last Admin cannot deactivate themselves', selfOff.status === 302 && (await h.userByEmail(lastAdmin.email)).is_active === true, String(selfOff.status));

  // --- a roles form that clears a role needs a confirm step
  await sql(`update core.role set can_edit_crm = true, can_manage_users = true where code = 'editor'`);
  const permsNow = await perms();
  const empty = await post(actor, '/admin/roles', []);
  t.check('a roles form with nothing checked is not saved', empty.status === 200 && empty.text.includes('Remove every permission') && (await perms()) === permsNow, String(empty.status));
  t.check('...the confirm page carries the confirm field and a form token', empty.text.includes('name="confirm_clear" value="1"') && empty.text.includes('name="_csrf"'));
  const confirmed = await post(actor, '/admin/roles', [['confirm_clear', '1']]);
  const editorRow = (await sql(`select * from core.role where code = 'editor'`))[0];
  t.check('with the confirm field it is saved', confirmed.status === 302 && !editorRow.can_edit_crm && !editorRow.can_manage_users, String(confirmed.status));
  const adminRow = (await sql(`select * from core.role where code = 'admin'`))[0];
  t.check('the Admin role keeps every permission whatever is posted', adminRow.can_manage_users && adminRow.can_publish && adminRow.can_export);
  const partial = await post(actor, '/admin/roles', [[`${role.editor}_can_publish`, '1']]);
  t.check('an ordinary permissions change needs no confirm step', partial.status === 302 && (await sql(`select can_publish from core.role where code = 'editor'`))[0].can_publish === true, String(partial.status));
  const logged = await sql(`select summary from core.audit_log where table_name = 'role' and action = 'update'`);
  t.check('permission changes are in the audit log', logged.length >= 2, String(logged.length));
});
