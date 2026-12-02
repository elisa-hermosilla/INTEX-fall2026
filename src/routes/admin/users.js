// Staff user management, roles and active sign-ins (admins only).
// One account system covers the admin site and the field app. There is no
// self sign-up: an admin creates every account.

const express = require('express');
const knex = require('../../db/knex');
const accounts = require('../../services/accounts');
const audit = require('../../services/audit');
const { requirePermission, PERMISSIONS } = require('../../middleware/auth');

const router = express.Router();
const manageUsers = requirePermission('can_manage_users');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const asArray = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

async function formOptions() {
  const [roles, projects] = await Promise.all([
    knex('role').where({ is_active: true }).orderBy('id'),
    knex('project').where({ is_active: true }).orderBy('name').select('id', 'name'),
  ]);
  return { roles, projects };
}

// Reads and checks the user form. Returns { values, errors }.
async function readForm(body, { existingId = null } = {}) {
  const values = {
    first_name: String(body.first_name || '').trim(),
    last_name: String(body.last_name || '').trim(),
    email: String(body.email || '').trim().toLowerCase(),
    preferred_language: body.preferred_language === 'pis' ? 'pis' : 'en',
    roleIds: asArray(body.roles).map(Number).filter(Number.isInteger),
    projectIds: asArray(body.projects).map(Number).filter(Number.isInteger),
    setup: body.setup === 'password' ? 'password' : 'invite',
    temp_password: String(body.temp_password || ''),
  };
  const errors = {};
  if (!values.first_name) errors.first_name = 'Enter a first name.';
  if (!values.last_name) errors.last_name = 'Enter a last name.';
  if (!EMAIL.test(values.email) || values.email.length > 254) errors.email = 'Enter a valid email address.';
  else {
    const clash = await knex('staff_user').whereRaw('lower(email) = ?', [values.email]).modify((q) => existingId && q.whereNot({ id: existingId })).first('id');
    if (clash) errors.email = 'Another account already uses this email.';
  }
  if (values.roleIds.length === 0) errors.roles = 'Choose at least one role.';
  if (!existingId && values.setup === 'password') {
    const problem = accounts.passwordProblem(values.temp_password);
    if (problem) errors.temp_password = problem;
  }
  return { values, errors };
}

const PERMISSION_LABELS = {
  can_edit_crm: 'Edit CRM records and notes',
  can_review_entries: 'Review field entries',
  can_publish: 'Publish pages and results',
  can_export: 'Export CRM to CSV',
  can_manage_users: 'Manage users and roles',
};

// ---------------------------------------------------------------- list
// One page, three tabs (v0.2): Users, Active Sign-ins, Roles & Permissions.
const ADMIN_SITE_ROLES = ['admin', 'editor', 'viewer'];

// Sign-ins that are still live. Sessions idle longer than their lifetime
// have expired even if nobody signed out.
const liveSignIns = () =>
  knex('sign_in as s')
    .join('staff_user as u', 'u.id', 's.user_id')
    .where({ 's.outcome': 'success' })
    .whereNull('s.ended_at')
    .whereRaw(`s.last_seen_at > now() - (case when s.app = 'field' then interval '30 days' else interval '8 hours' end)`);

router.get('/users', manageUsers, async (req, res) => {
  const tab = ['users', 'signins', 'roles'].includes(req.query.tab) ? req.query.tab : 'users';
  const search = String(req.query.q || '').trim().slice(0, 100);
  const options = await formOptions();
  const role = options.roles.some((r) => r.code === req.query.role) ? req.query.role : '';
  // "?archived=1" is the older address for the deactivated list; keep it working.
  const status = req.query.status === 'deactivated' || req.query.archived === '1' ? 'deactivated' : '';

  const [userCount, signInCount] = await Promise.all([
    knex('staff_user').where({ is_active: true }).count('* as n').first(),
    liveSignIns().count('* as n').first(),
  ]);
  const tabs = [
    { key: 'users', label: 'Users', count: Number(userCount.n) },
    { key: 'signins', label: 'Active Sign-ins', count: Number(signInCount.n) },
    { key: 'roles', label: 'Roles & Permissions' },
  ];
  const view = { title: 'Users & Access', section: 'users', styles: ['/css/admin-manage.css'], tab, tabs, search, role, status, filtersOpen: req.query.filters === 'open', ...options };

  if (tab === 'signins') {
    const signIns = await liveSignIns()
      .modify((q) => {
        if (!search) return;
        const like = `%${search.replace(/[%_\\]/g, '\\$&')}%`;
        q.where((w) => w.whereRaw("(u.first_name || ' ' || u.last_name) ilike ?", [like]).orWhere('u.email', 'ilike', like).orWhere('s.browser', 'ilike', like));
      })
      .orderBy('s.started_at', 'desc')
      .select('s.id', 's.app', 's.browser', 's.started_at', 's.last_seen_at', 'u.first_name', 'u.last_name', 'u.email');
    return res.render('admin/users/index', { ...view, signIns });
  }

  if (tab === 'roles') {
    const roles = await knex('role').orderBy('id');
    return res.render('admin/users/index', { ...view, roleRows: roles, labels: PERMISSION_LABELS, permissions: PERMISSIONS });
  }

  const users = await knex('staff_user as u')
    .where('u.is_active', status !== 'deactivated')
    .modify((q) => {
      if (search) {
        // Bound as a parameter; % and _ in the search text are matched literally.
        const like = `%${search.replace(/[%_\\]/g, '\\$&')}%`;
        q.where((w) => w.whereRaw("(u.first_name || ' ' || u.last_name) ilike ?", [like]).orWhere('u.email', 'ilike', like));
      }
      if (role) q.whereExists(knex('user_role as ur').join('role as r', 'r.id', 'ur.role_id').whereRaw('ur.user_id = u.id').where('r.code', role).select(knex.raw('1')));
    })
    .orderBy(['u.first_name', 'u.last_name'])
    .select(
      'u.*',
      knex.raw(`(select coalesce(json_agg(json_build_object('code', r.code, 'label', r.label) order by r.id), '[]') from user_role ur join role r on r.id = ur.role_id where ur.user_id = u.id) as roles`),
      knex.raw(`(select coalesce(json_agg(p.name order by p.name), '[]') from user_assignment ua join project p on p.id = ua.project_id where ua.user_id = u.id) as projects`),
      knex.raw(`exists (select 1 from sign_in s where s.user_id = u.id and s.outcome = 'success' and s.ended_at is null and s.last_seen_at > now() - interval '5 minutes') as online`),
      knex.raw(`(select max(s.started_at) from sign_in s where s.user_id = u.id and s.outcome = 'success') as last_sign_in_at`)
    );

  // Two sections. Someone who holds both kinds of role appears in both.
  const codesOf = (u) => u.roles.map((r) => r.code);
  const sections = [
    { key: 'admin', title: 'Admins, Editors and Viewers', text: 'Sign in to the admin site.', users: users.filter((u) => codesOf(u).some((c) => ADMIN_SITE_ROLES.includes(c)) || u.roles.length === 0), presetRole: 'viewer' },
    { key: 'field', title: 'Field staff', text: 'Sign in to the SR&C app on their phones.', users: users.filter((u) => codesOf(u).includes('field_staff')), presetRole: 'field_staff' },
  ];
  return res.render('admin/users/index', { ...view, sections });
});

// ---------------------------------------------------------------- create
// The two Invite User buttons open the same form in a pop-up (v0.3). "kind"
// only decides which optional fields are shown: an admin-site invite leaves
// out the app language and project picker, which matter to field staff only.
// It is carried in a hidden field so the form looks the same when it comes
// back with a validation error. It is not a permission: roles are still
// whatever is ticked.
const inviteKind = (value) => (value === 'field_staff' || value === 'field' ? 'field' : ['admin', 'editor', 'viewer'].includes(value) ? 'admin' : 'any');

router.get('/users/new', manageUsers, async (req, res) => {
  const options = await formOptions();
  // "?role=field_staff" ticks that role, so each Invite User button on the
  // list still preselects a fitting role when JavaScript is off.
  const preset = options.roles.find((r) => r.code === req.query.role);
  res.render('admin/users/form', {
    title: 'Invite User',
    section: 'users',
    person: null,
    kind: inviteKind(req.query.role),
    values: { first_name: '', last_name: '', email: '', preferred_language: 'en', roleIds: preset ? [preset.id] : [], projectIds: [], setup: 'invite' },
    errors: {},
    ...options,
  });
});

router.post('/users', manageUsers, async (req, res) => {
  const { values, errors } = await readForm(req.body);
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/users/form', { title: 'Invite User', section: 'users', person: null, kind: inviteKind(req.body.invite_kind), values, errors, ...(await formOptions()) });
  }

  // With an invite, the account gets an unusable random password until the
  // user sets their own from the emailed link.
  const usesInvite = values.setup === 'invite';
  const passwordHash = await accounts.hashPassword(usesInvite ? accounts.randomToken() : values.temp_password);

  const user = await knex.transaction(async (trx) => {
    const [row] = await trx('staff_user')
      .insert({
        first_name: values.first_name,
        last_name: values.last_name,
        email: values.email,
        preferred_language: values.preferred_language,
        password_hash: passwordHash,
        must_change_password: !usesInvite,
      })
      .returning('*');
    await trx('user_role').insert(values.roleIds.map((role_id) => ({ user_id: row.id, role_id })));
    if (values.projectIds.length) await trx('user_assignment').insert(values.projectIds.map((project_id) => ({ user_id: row.id, project_id })));
    await audit.log(req, { action: 'create', table: 'core.staff_user', recordId: row.id, summary: `Created account for ${row.first_name} ${row.last_name} (${usesInvite ? 'invite link' : 'temporary password'})`, changes: { roles: [null, values.roleIds], projects: [null, values.projectIds] }, trx });
    return row;
  });

  if (usesInvite) {
    await accounts.sendInvite(user, req.user.id);
    req.flash('success', `Invite sent to ${user.email}. The link lasts 72 hours.`);
  } else {
    req.flash('success', `Account created for ${user.first_name}. Give them the temporary password; they must change it at first sign-in.`);
  }
  return res.redirect('/admin/users');
});

// ---------------------------------------------------------------- edit
async function loadPerson(id) {
  if (!Number.isInteger(id)) return null;
  const person = await knex('staff_user').where({ id }).first();
  if (!person) return null;
  person.roleIds = (await knex('user_role').where({ user_id: id }).select('role_id')).map((r) => r.role_id);
  person.projectIds = (await knex('user_assignment').where({ user_id: id }).select('project_id')).map((r) => r.project_id);
  return person;
}

router.get('/users/:id', manageUsers, async (req, res, next) => {
  const person = await loadPerson(Number(req.params.id));
  if (!person) return next();
  return res.render('admin/users/form', { title: `Edit ${person.first_name} ${person.last_name}`, section: 'users', person, values: person, errors: {}, ...(await formOptions()) });
});

router.post('/users/:id', manageUsers, async (req, res, next) => {
  const person = await loadPerson(Number(req.params.id));
  if (!person) return next();
  const { values, errors } = await readForm(req.body, { existingId: person.id });

  // An admin cannot lock themselves out by dropping their own admin role.
  if (person.id === req.user.id) {
    const adminRole = await knex('role').where({ code: 'admin' }).first('id');
    if (!values.roleIds.includes(adminRole.id)) errors.roles = 'You cannot remove your own Admin role. Ask another admin.';
  }
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/users/form', { title: `Edit ${person.first_name} ${person.last_name}`, section: 'users', person, values, errors, ...(await formOptions()) });
  }

  await knex.transaction(async (trx) => {
    const fields = ['first_name', 'last_name', 'email', 'preferred_language'];
    const changes = audit.diff(person, values, fields);
    await trx('staff_user').where({ id: person.id }).update({ first_name: values.first_name, last_name: values.last_name, email: values.email, preferred_language: values.preferred_language });
    await trx('user_role').where({ user_id: person.id }).del();
    await trx('user_role').insert(values.roleIds.map((role_id) => ({ user_id: person.id, role_id })));
    await trx('user_assignment').where({ user_id: person.id }).del();
    if (values.projectIds.length) await trx('user_assignment').insert(values.projectIds.map((project_id) => ({ user_id: person.id, project_id })));
    if (String(person.roleIds.sort()) !== String(values.roleIds.sort())) changes.roles = [person.roleIds, values.roleIds];
    if (String(person.projectIds.sort()) !== String(values.projectIds.sort())) changes.projects = [person.projectIds, values.projectIds];
    await audit.log(req, { action: 'update', table: 'core.staff_user', recordId: person.id, summary: `Updated ${values.first_name} ${values.last_name}`, changes, trx });
  });
  req.flash('success', 'Changes saved.');
  return res.redirect('/admin/users');
});

// Deactivate (archive) or restore. Users are never deleted, so history stays intact.
router.post('/users/:id/active', manageUsers, async (req, res, next) => {
  const person = await loadPerson(Number(req.params.id));
  if (!person) return next();
  const makeActive = req.body.active === '1';
  if (person.id === req.user.id && !makeActive) {
    req.flash('error', 'You cannot deactivate your own account.');
    return res.redirect(`/admin/users/${person.id}`);
  }
  await knex('staff_user').where({ id: person.id }).update({ is_active: makeActive });
  if (!makeActive) {
    // Deactivating also ends every live sign-in for that person.
    const live = await knex('sign_in').where({ user_id: person.id, outcome: 'success' }).whereNull('ended_at').select('id');
    for (const row of live) await accounts.endSignIn(row.id, { reason: 'revoked', endedBy: req.user.id });
  }
  await audit.log(req, { action: makeActive ? 'restore' : 'archive', table: 'core.staff_user', recordId: person.id, summary: `${makeActive ? 'Restored' : 'Deactivated'} ${person.first_name} ${person.last_name}` });
  req.flash('success', `${person.first_name} ${person.last_name} was ${makeActive ? 'restored' : 'deactivated'}.`);
  return res.redirect('/admin/users');
});

// A new 72-hour link: for a first invite that expired, or a forgotten password.
router.post('/users/:id/invite', manageUsers, async (req, res, next) => {
  const person = await loadPerson(Number(req.params.id));
  if (!person) return next();
  await accounts.sendInvite(person, req.user.id);
  await audit.log(req, { action: 'update', table: 'core.staff_user', recordId: person.id, summary: `Sent a set-password link to ${person.first_name} ${person.last_name}` });
  req.flash('success', `A set-password link was emailed to ${person.email}.`);
  return res.redirect(`/admin/users/${person.id}`);
});

// Remote sign-out from the Active sign-ins list.
router.post('/sign-ins/:id/end', manageUsers, async (req, res) => {
  const id = Number(req.params.id);
  if (Number.isInteger(id)) {
    await accounts.endSignIn(id, { reason: 'revoked', endedBy: req.user.id });
    await audit.log(req, { action: 'update', table: 'core.sign_in', recordId: id, summary: 'Signed a session out remotely' });
  }
  req.flash('success', 'That session was signed out.');
  res.redirect('/admin/users?tab=signins');
});

// ---------------------------------------------------------------- roles

// Roles & Permissions is a tab of Users & Access (v0.2); the old address still works.
router.get('/roles', manageUsers, (req, res) => res.redirect('/admin/users?tab=roles'));

router.post('/roles', manageUsers, async (req, res) => {
  const roles = await knex('role').orderBy('id');
  await knex.transaction(async (trx) => {
    for (const role of roles) {
      // The Admin role always keeps every permission, so nobody can lock
      // the organization out of its own admin site.
      if (role.code === 'admin') continue;
      const update = {};
      for (const p of PERMISSIONS) update[p] = req.body[`${role.id}_${p}`] === '1';
      const changes = audit.diff(role, update, PERMISSIONS);
      if (Object.keys(changes).length === 0) continue;
      await trx('role').where({ id: role.id }).update(update);
      await audit.log(req, { action: 'update', table: 'core.role', recordId: role.id, summary: `Changed permissions for the ${role.label} role`, changes, trx });
    }
  });
  req.flash('success', 'Permissions saved.');
  res.redirect('/admin/users?tab=roles');
});

module.exports = router;
