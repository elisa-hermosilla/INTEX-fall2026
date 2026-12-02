// Staff user management, roles and active sign-ins.
// One account system covers the admin site and the field app. There is no
// self sign-up: an admin creates every account.
//
// Who may do what here (v0.4, SEC-09):
//   - Every route needs the "Manage users and roles" permission.
//   - Only someone who holds the Admin role may give or remove the Admin
//     role, change what each role may do, or change an Admin's account at
//     all. Otherwise a person who was only given "Manage users" could make
//     themselves an Admin, or take an Admin's account over by changing its
//     email address and sending a set-password link.
//   - Nobody may change their own roles.
//   - No change may leave SR&C without an active Admin.

const express = require('express');
const knex = require('../../db/knex');
const accounts = require('../../services/accounts');
const links = require('../../services/password-reset');
const audit = require('../../services/audit');
const submitOnce = require('../../services/submit-once');
const v = require('../../validation');
const { requirePermission, requireAdmin, forbidden, PERMISSIONS } = require('../../middleware/auth');

const router = express.Router();
const manageUsers = requirePermission('can_manage_users');

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
const fullName = (p) => `${p.first_name} ${p.last_name}`.trim();

/**
 * The roles and projects the user form offers.
 *
 * Only active ones are offered for new choices. When editing, a role or
 * project the person ALREADY has is listed too, even if it has since been
 * deactivated, marked "(deactivated)". Before, the form listed active
 * projects only and saving replaced every assignment, so opening and saving
 * a user silently removed them from any deactivated project (SITE-07).
 */
async function formOptions(person = null, db = knex) {
  const held = { roles: person ? person.roleIds : [], projects: person ? person.projectIds : [] };
  const [roles, projects] = await Promise.all([
    db('role').where((w) => w.where({ is_active: true }).orWhereIn('id', held.roles)).orderBy('id'),
    db('project').where((w) => w.where({ is_active: true }).orWhereIn('id', held.projects)).orderBy('name').select('id', 'name', 'is_active'),
  ]);
  const label = (row, text) => (row.is_active ? text : `${text} (deactivated)`);
  return {
    roles: roles.map((r) => ({ ...r, shown: label(r, r.label) })),
    projects: projects.map((p) => ({ ...p, shown: label(p, p.name) })),
  };
}

// Reads and checks the user form. Returns { values, errors }.
// `person` is the account being edited (null when creating); `options` is
// what the form offered, so an id that was never on the form is refused.
async function readForm(req, { person = null, options }) {
  const body = req.body;
  const first = v.text(body.first_name, { max: 100, required: true, label: 'a first name' });
  const last = v.text(body.last_name, { max: 100, required: true, label: 'a last name' });
  const address = v.email(body.email);
  // Role ids are smallint keys; project ids are integers. A value that is
  // not a plain id, or that the form did not offer, is an error on that
  // field, never a database error (ERR-04). Repeats are folded into one.
  const roleList = v.idList(body.roles, { max: v.SMALLINT_MAX, label: 'roles' });
  const projectList = v.idList(body.projects, { label: 'projects' });

  const values = {
    first_name: first.value,
    last_name: last.value,
    email: address.value,
    preferred_language: body.preferred_language === 'pis' ? 'pis' : 'en',
    roleIds: roleList.value,
    projectIds: projectList.value,
    setup: body.setup === 'password' ? 'password' : 'invite',
    temp_password: typeof body.temp_password === 'string' ? body.temp_password : '',
  };
  const errors = {};
  if (first.error) errors.first_name = first.error;
  if (last.error) errors.last_name = last.error;
  if (address.error) errors.email = address.error;
  else {
    const clash = await knex('staff_user').whereRaw('lower(email) = ?', [values.email]).modify((q) => person && q.whereNot({ id: person.id })).first('id');
    if (clash) errors.email = 'Another account already uses this email.';
  }

  // --- roles
  const adminRole = options.roles.find((r) => r.code === 'admin');
  const isSelf = Boolean(person) && person.id === req.user.id;
  if (isSelf && body.roles === undefined) {
    // Your own role boxes are shown switched off, so the browser sends none.
    values.roleIds = person.roleIds.slice();
  } else if (roleList.error || values.roleIds.some((id) => !options.roles.some((r) => r.id === id))) {
    errors.roles = 'Choose roles from the list.';
    values.roleIds = values.roleIds.filter((id) => options.roles.some((r) => r.id === id));
  } else if (values.roleIds.length === 0) {
    errors.roles = 'Choose at least one role.';
  } else if (isSelf && !sameSet(values.roleIds, person.roleIds)) {
    errors.roles = 'You cannot change your own roles. Ask another admin.';
    values.roleIds = person.roleIds.slice();
  } else if (adminRole && !req.user.isAdmin && values.roleIds.includes(adminRole.id) !== Boolean(person && person.roleIds.includes(adminRole.id))) {
    errors.roles = 'Only an Admin can give or remove the Admin role.';
  }

  // --- projects
  if (projectList.error || values.projectIds.some((id) => !options.projects.some((p) => p.id === id))) {
    errors.projects = 'Choose projects from the list.';
    values.projectIds = values.projectIds.filter((id) => options.projects.some((p) => p.id === id));
  }

  if (!person && values.setup === 'password') {
    // No "type it again" field: the admin reads this password out to the person.
    const problem = await accounts.passwordProblem(values.temp_password, { needConfirm: false, user: values });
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

// ---------------------------------------------------------------- the "at least one Admin" rule
// Any change that could remove the last active Admin runs inside a
// transaction that first locks the Admin role's row. The lock makes such
// changes take turns, so two admins demoting each other at the same moment
// cannot both pass the count below.
const lockAdminRole = (trx) => trx('role').where({ code: 'admin' }).forUpdate().first('id');

async function assertAnAdminRemains(trx) {
  const row = await trx('user_role as ur').join('role as r', 'r.id', 'ur.role_id').join('staff_user as u', 'u.id', 'ur.user_id').where({ 'r.code': 'admin', 'u.is_active': true }).count('* as n').first();
  if (Number(row.n) === 0) throw Object.assign(new Error('no active admin would remain'), { code: 'NO_ADMIN' });
}
const NO_ADMIN_MESSAGE = 'This change would leave SR&C with no active Admin. Give another person the Admin role first.';

// ---------------------------------------------------------------- list
// One page, three tabs (v0.2): Users, Active Sign-ins, Roles & Permissions.
const ADMIN_SITE_ROLES = ['admin', 'editor', 'viewer'];

// Sign-ins that are still live: not ended, and their stored session still
// exists and has not expired (AUTH-04). Before, a row whose session had
// expired or been replaced stayed on the list for hours.
const liveSignIns = () =>
  knex('sign_in as s')
    .join('staff_user as u', 'u.id', 's.user_id')
    .where({ 's.outcome': 'success' })
    .whereNull('s.ended_at')
    .whereRaw('exists (select 1 from public.session ss where ss.sid = s.session_sid and ss.expire > now())');

router.get('/users', manageUsers, async (req, res) => {
  const tab = ['users', 'signins', 'roles'].includes(req.query.tab) ? req.query.tab : 'users';
  // Search text over the limit is ignored rather than cut (a search is not a save).
  const typed = v.text(req.query.q, { max: 100 });
  const search = typed.error ? '' : typed.value;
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
  const view = { title: 'Users & Access', section: 'users', styles: ['/css/admin-manage.css'], tab, tabs, search, role, status, filtersOpen: req.query.filters === 'open', canSetAdmin: req.user.isAdmin, ...options };

  if (tab === 'signins') {
    const signIns = await liveSignIns()
      .modify((q) => {
        if (!search) return;
        const like = `%${search.replace(/[%_\\]/g, '\\$&')}%`;
        q.where((w) => w.whereRaw("(u.first_name || ' ' || u.last_name) ilike ?", [like]).orWhere('u.email', 'ilike', like).orWhere('s.browser', 'ilike', like));
      })
      .orderBy([{ column: 's.started_at', order: 'desc' }, { column: 's.id', order: 'desc' }])
      .select('s.id', 's.app', 's.browser', 's.started_at', 's.last_seen_at', 'u.first_name', 'u.last_name', 'u.email');
    // sign_in.id is a bigint, which arrives as text: compare as text.
    const ownId = String((req.session && req.session.signInId) || '');
    return res.render('admin/users/index', { ...view, signIns: signIns.map((s) => ({ ...s, own: String(s.id) === ownId })) });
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
    .orderBy(['u.first_name', 'u.last_name', 'u.id'])
    .select(
      'u.id', 'u.first_name', 'u.last_name', 'u.email', 'u.is_active', 'u.last_active_at', 'u.last_synced_at',
      // "Locked" badge (AUTH-02): the lock an admin could not see before.
      knex.raw('(u.locked_until is not null and u.locked_until > now()) as locked'),
      knex.raw(`(select coalesce(json_agg(json_build_object('code', r.code, 'label', r.label) order by r.id), '[]') from user_role ur join role r on r.id = ur.role_id where ur.user_id = u.id) as roles`),
      // A deactivated project is named as such, here as on the form (SITE-07).
      knex.raw(`(select coalesce(json_agg(case when p.is_active then p.name else p.name || ' (deactivated)' end order by p.name), '[]') from user_assignment ua join project p on p.id = ua.project_id where ua.user_id = u.id) as projects`),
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
// only decides which parts are shown. An admin-site invite leaves out the
// app language and the project picker, which matter to field staff only, and
// therefore does not offer the Field staff role either (v0.4, SITE-09:
// before, the role could be ticked there with no way to choose projects).
// It is carried in a hidden field so the form looks the same when it comes
// back with a validation error. It is not a permission: the server accepts
// whatever roles are sent, under the rules in readForm.
const inviteKind = (value) => (value === 'field_staff' || value === 'field' ? 'field' : ['admin', 'editor', 'viewer'].includes(value) ? 'admin' : 'any');

const renderNew = (req, res, { values, errors, kind, options }, status = 200) => {
  // If Field staff is ticked after all, show the whole form so nothing that
  // was sent is hidden.
  const fieldRole = options.roles.find((r) => r.code === 'field_staff');
  const shownKind = kind === 'admin' && fieldRole && values.roleIds.includes(fieldRole.id) ? 'any' : kind;
  return res.status(status).render('admin/users/form', { title: 'Invite User', section: 'users', person: null, kind: shownKind, values, errors, isSelf: false, canSetAdmin: req.user.isAdmin, devices: [], locked: false, ...options });
};

router.get('/users/new', manageUsers, async (req, res) => {
  const options = await formOptions();
  // "?role=field_staff" ticks that role, so each Invite User button on the
  // list still preselects a fitting role when JavaScript is off.
  const preset = options.roles.find((r) => r.code === req.query.role);
  return renderNew(req, res, {
    kind: inviteKind(req.query.role),
    values: { first_name: '', last_name: '', email: '', preferred_language: 'en', roleIds: preset ? [preset.id] : [], projectIds: [], setup: 'invite' },
    errors: {},
    options,
  });
});

router.post('/users', manageUsers, async (req, res) => {
  // A double click, or the Back button and Send again, must not create the
  // account or send the invite twice (v0.4, Phase 5). The form's one-time
  // token is claimed before anything else: a repeat is answered like the
  // first one, instead of failing on "this email is already in use".
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(303, once.result || '/admin/users');

  const options = await formOptions();
  const { values, errors } = await readForm(req, { options });
  const kind = inviteKind(req.body.invite_kind);
  // A refused form gives its token back, so the corrected form can be sent.
  const refuse = async (problems) => {
    await submitOnce.release(req.body._once);
    return renderNew(req, res, { values, errors: problems, kind, options }, 400);
  };
  if (Object.keys(errors).length) return refuse(errors);

  // With an invite, the account gets an unusable random password until the
  // user sets their own from the emailed link.
  const usesInvite = values.setup === 'invite';
  const passwordHash = await accounts.hashPassword(usesInvite ? accounts.randomToken() : values.temp_password);
  const labels = (ids, list, key) => list.filter((x) => ids.includes(x.id)).map((x) => x[key]);

  const created = await v
    .onDuplicate(
    () =>
      knex.transaction(async (trx) => {
        const [row] = await trx('staff_user')
          .insert({ first_name: values.first_name, last_name: values.last_name, email: values.email, preferred_language: values.preferred_language, password_hash: passwordHash, must_change_password: !usesInvite })
          .returning('*');
        await trx('user_role').insert(values.roleIds.map((role_id) => ({ user_id: row.id, role_id })));
        if (values.projectIds.length) await trx('user_assignment').insert(values.projectIds.map((project_id) => ({ user_id: row.id, project_id })));
        // Names, not ids, so the Audit Log can be read without a lookup (SITE-08).
        await audit.log(req, {
          action: 'create',
          table: 'core.staff_user',
          recordId: row.id,
          summary: `Created account for ${fullName(row)} (${usesInvite ? 'invite link' : 'temporary password'})`,
          changes: { roles: [null, labels(values.roleIds, options.roles, 'label')], projects: [null, labels(values.projectIds, options.projects, 'name')] },
          trx,
        });
        return row;
      }),
    ['staff_user_email_lower_uq']
    )
    .catch(async (err) => {
      // An unexpected failure must not use the form up either.
      await submitOnce.release(req.body._once);
      throw err;
    });
  // Two admins adding the same address at the same moment: the second one
  // gets the ordinary message instead of an error page.
  if (created.duplicate) return refuse({ email: 'Another account already uses this email.' });
  const user = created.value;

  if (usesInvite) {
    const sent = await links.sendInvite(user, req.user.id);
    if (sent.ok) req.flash('success', `Invite sent to ${user.email}. The link lasts ${links.INVITE_HOURS} hours.`);
    else req.flash('error', `The account for ${user.first_name} was created, but the invite email could not be sent. Open the user and send a set-password link again.`);
  } else {
    req.flash('success', `Account created for ${user.first_name}. Give them the temporary password; they must change it at first sign-in.`);
  }
  await submitOnce.finish(req.body._once, '/admin/users');
  return res.redirect('/admin/users');
});

// ---------------------------------------------------------------- edit
async function loadPerson(id, db = knex) {
  if (!id) return null;
  const person = await db('staff_user').where({ id }).first();
  if (!person) return null;
  const roles = await db('user_role as ur').join('role as r', 'r.id', 'ur.role_id').where({ 'ur.user_id': id }).orderBy('r.id').select('r.id', 'r.code', 'r.label');
  person.roleIds = roles.map((r) => r.id);
  person.roleCodes = roles.map((r) => r.code);
  person.projectIds = (await db('user_assignment').where({ user_id: id }).select('project_id')).map((r) => r.project_id);
  person.locked = Boolean(person.locked_until && new Date(person.locked_until) > new Date());
  return person;
}

// Loads the user named in the address for a /users/:id route, and applies
// the rule that only an Admin may touch an Admin's account. Ids are plain
// digits within the integer range; anything else is "not found".
async function withPerson(req, res, next) {
  const person = await loadPerson(v.toId(req.params.id));
  if (!person) return next('route');
  if (person.roleCodes.includes('admin') && !req.user.isAdmin) return forbidden(res, "Only an Admin can open or change an Admin's account.");
  req.person = person;
  return next();
}

const renderEdit = async (req, res, { person, values, errors, options }, status = 200) =>
  res.status(status).render('admin/users/form', {
    title: `Edit ${fullName(person)}`,
    section: 'users',
    person,
    kind: 'any',
    values,
    errors,
    isSelf: person.id === req.user.id,
    canSetAdmin: req.user.isAdmin,
    locked: person.locked,
    devices: await accounts.listTrustedDevices(person.id),
    ...options,
  });

router.get('/users/:id', manageUsers, withPerson, async (req, res, next) => {
  const person = req.person;
  if (!person) return next();
  return renderEdit(req, res, { person, values: person, errors: {}, options: await formOptions(person) });
});

router.post('/users/:id', manageUsers, withPerson, async (req, res, next) => {
  const person = req.person;
  if (!person) return next();
  const options = await formOptions(person);
  const { values, errors } = await readForm(req, { person, options });
  if (Object.keys(errors).length) return renderEdit(req, res, { person, values, errors, options }, 400);

  const rolesChanged = !sameSet(person.roleIds, values.roleIds);
  const projectsChanged = !sameSet(person.projectIds, values.projectIds);
  const names = (ids, list, key) => list.filter((x) => ids.includes(x.id)).map((x) => x[key]);

  const result = await v.onDuplicate(async () => {
    try {
      await knex.transaction(async (trx) => {
        if (rolesChanged) await lockAdminRole(trx);
        const fields = ['first_name', 'last_name', 'email', 'preferred_language'];
        const changes = audit.diff(person, values, fields);
        await trx('staff_user').where({ id: person.id }).update({ first_name: values.first_name, last_name: values.last_name, email: values.email, preferred_language: values.preferred_language });
        if (rolesChanged) {
          await trx('user_role').where({ user_id: person.id }).del();
          await trx('user_role').insert(values.roleIds.map((role_id) => ({ user_id: person.id, role_id })));
          await assertAnAdminRemains(trx);
          // A browser trusted under the old roles must prove itself again (SEC-11).
          await accounts.revokeTrustedDevices(person.id, trx);
          changes.roles = [names(person.roleIds, options.roles, 'label'), names(values.roleIds, options.roles, 'label')];
        }
        if (projectsChanged) {
          // Only what was unticked is removed and only what was ticked is
          // added. An assignment to a deactivated project stays unless its
          // own box (shown as "(deactivated)") was unticked.
          const removed = person.projectIds.filter((id) => !values.projectIds.includes(id));
          const added = values.projectIds.filter((id) => !person.projectIds.includes(id));
          if (removed.length) await trx('user_assignment').where({ user_id: person.id }).whereIn('project_id', removed).del();
          if (added.length) await trx('user_assignment').insert(added.map((project_id) => ({ user_id: person.id, project_id })));
          changes.projects = [names(person.projectIds, options.projects, 'shown'), names(values.projectIds, options.projects, 'shown')];
        }
        if (Object.keys(changes).length === 0) return;
        await audit.log(req, { action: 'update', table: 'core.staff_user', recordId: person.id, summary: `Updated ${values.first_name} ${values.last_name}`, changes, trx });
      });
      return {};
    } catch (err) {
      if (err.code === 'NO_ADMIN') return { noAdmin: true };
      throw err;
    }
  }, ['staff_user_email_lower_uq']);

  if (result.duplicate) return renderEdit(req, res, { person, values, errors: { email: 'Another account already uses this email.' }, options }, 400);
  if (result.value.noAdmin) return renderEdit(req, res, { person, values, errors: { roles: NO_ADMIN_MESSAGE }, options }, 400);
  req.flash('success', 'Changes saved.');
  return res.redirect('/admin/users');
});

// Deactivate (archive) or restore. Users are never deleted, so history stays intact.
router.post('/users/:id/active', manageUsers, withPerson, async (req, res, next) => {
  const person = req.person;
  if (!person) return next();
  const back = `/admin/users/${person.id}`;
  // Only the two values the form sends. Before, anything but "1" deactivated.
  if (req.body.active !== '0' && req.body.active !== '1') {
    req.flash('error', 'That request was not understood. Nothing was changed.');
    return res.redirect(back);
  }
  const makeActive = req.body.active === '1';
  if (person.id === req.user.id && !makeActive) {
    req.flash('error', 'You cannot deactivate your own account.');
    return res.redirect(back);
  }
  if (person.is_active === makeActive) {
    req.flash('success', `${fullName(person)} is already ${makeActive ? 'active' : 'deactivated'}.`);
    return res.redirect(back);
  }

  let sessions = [];
  try {
    await knex.transaction(async (trx) => {
      await lockAdminRole(trx);
      await trx('staff_user').where({ id: person.id }).update({ is_active: makeActive });
      if (!makeActive) {
        await assertAnAdminRemains(trx);
        // Deactivating ends every live sign-in and forgets every trusted
        // browser, so restoring the account later starts from nothing (SEC-11).
        sessions = await accounts.endAllSignIns(trx, person.id, { reason: 'revoked', endedBy: req.user.id });
        await accounts.revokeTrustedDevices(person.id, trx);
      }
      await audit.log(req, { action: makeActive ? 'restore' : 'archive', table: 'core.staff_user', recordId: person.id, summary: `${makeActive ? 'Restored' : 'Deactivated'} ${fullName(person)}`, trx });
    });
  } catch (err) {
    if (err.code !== 'NO_ADMIN') throw err;
    req.flash('error', NO_ADMIN_MESSAGE);
    return res.redirect(back);
  }
  await accounts.dropSessions(sessions);
  req.flash('success', `${fullName(person)} was ${makeActive ? 'restored' : 'deactivated'}.`);
  return res.redirect('/admin/users');
});

// A new 72-hour link: for a first invite that expired, or a forgotten
// password. It follows the same rules as "Forgot your password" (SEC-04):
// the new link cancels the older ones, and using it signs the person out
// everywhere.
router.post('/users/:id/invite', manageUsers, withPerson, async (req, res, next) => {
  const person = req.person;
  if (!person) return next();
  const back = `/admin/users/${person.id}`;
  if (!person.is_active) {
    req.flash('error', 'This account is deactivated. Restore it before sending a set-password link.');
    return res.redirect(back);
  }
  // One email per press of the button, however many times the form arrives.
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(303, once.result || back);

  const sent = await links.sendInvite(person, req.user.id);
  if (!sent.ok) {
    await submitOnce.release(req.body._once);
    req.flash('error', `The email to ${person.email} could not be sent. Try again.`);
    return res.redirect(back);
  }
  // An admin resetting someone's password means the old one is no longer
  // trusted, so their remembered browsers are forgotten now, not only when
  // the link is used (SEC-11).
  await accounts.revokeTrustedDevices(person.id);
  await audit.log(req, { action: 'update', table: 'core.staff_user', recordId: person.id, summary: `Sent a set-password link to ${fullName(person)}` });
  req.flash('success', `A set-password link was emailed to ${person.email}. It lasts ${links.INVITE_HOURS} hours and replaces any earlier link.`);
  await submitOnce.finish(req.body._once, back);
  return res.redirect(back);
});

// Lifts a lockout (AUTH-02). A locked person is told to ask an admin; this
// is what the admin then does.
router.post('/users/:id/unlock', manageUsers, withPerson, async (req, res, next) => {
  const person = req.person;
  if (!person) return next();
  if (!person.locked && !person.failed_sign_ins) {
    req.flash('success', `${fullName(person)} is not locked.`);
    return res.redirect(`/admin/users/${person.id}`);
  }
  await knex.transaction(async (trx) => {
    await accounts.clearLock(person.id, trx);
    await audit.log(req, { action: 'unlock', table: 'core.staff_user', recordId: person.id, summary: `Unlocked the account of ${fullName(person)} after failed sign-in attempts`, trx });
  });
  req.flash('success', `${fullName(person)} can sign in again.`);
  return res.redirect(`/admin/users/${person.id}`);
});

// Forgets one remembered browser ("Trust this device"), so it is asked for
// the emailed code again (SEC-11).
router.post('/users/:id/devices/:deviceId/remove', manageUsers, withPerson, async (req, res, next) => {
  const person = req.person;
  const deviceId = v.toId(req.params.deviceId);
  if (!person || !deviceId) return next();
  const device = (await accounts.listTrustedDevices(person.id)).find((d) => String(d.id) === String(deviceId));
  if (!device) {
    req.flash('error', 'That device was already removed. Nothing was changed.');
    return res.redirect(`/admin/users/${person.id}`);
  }
  await knex.transaction(async (trx) => {
    await accounts.revokeTrustedDevices(person.id, trx, deviceId);
    await audit.log(req, { action: 'update', table: 'core.trusted_device', recordId: deviceId, summary: `Removed a trusted device (${device.browser}) of ${fullName(person)}`, trx });
  });
  req.flash('success', `That device will be asked for the emailed code the next time ${person.first_name} signs in.`);
  return res.redirect(`/admin/users/${person.id}`);
});

// ---------------------------------------------------------------- remote sign-out
// From the Active Sign-ins list.
router.post('/sign-ins/:signInId/end', manageUsers, async (req, res, next) => {
  const id = v.toId(req.params.signInId);
  if (!id) return next();
  const list = '/admin/users?tab=signins';
  const row = await liveSignIns().where('s.id', id).first('s.id', 's.user_id', 's.app', 's.browser', 'u.first_name', 'u.last_name');
  const gone = () => {
    // Say what really happened, and write nothing to the audit log: before,
    // ending a session that did not exist was reported and logged as done.
    req.flash('error', 'That session had already ended. Nothing was changed.');
    return res.redirect(list);
  };
  if (!row) return gone();

  // Ending the session you are using signs you out. Ask first, on a page of
  // its own so it also works without JavaScript.
  const own = String(row.id) === String((req.session && req.session.signInId) || '');
  if (own && req.body.confirm !== '1') {
    return res.render('admin/users/confirm', {
      title: 'Sign out of this session',
      section: 'users',
      heading: 'Sign yourself out?',
      message: 'This is the session you are using right now. Ending it signs you out, and you will need to sign in again.',
      action: `/admin/sign-ins/${id}/end`,
      fields: { confirm: '1' },
      button: 'Yes, Sign Me Out',
      danger: true,
      backHref: list,
    });
  }

  const ended = await accounts.endSignIn(id, { reason: 'revoked', endedBy: req.user.id });
  if (!ended) return gone();
  // The usual reason for this button is a lost phone or laptop. Its
  // "trusted device" cookie must stop working too, or the finder could sign
  // straight back in with the password alone (SEC-11).
  await accounts.revokeTrustedDevices(row.user_id);
  const where = row.app === 'field' ? 'SR&C app' : 'admin site';
  await audit.log(req, {
    action: 'update',
    table: 'core.sign_in',
    recordId: id,
    summary: own ? `${req.user.name} ended their own session (${where}, ${row.browser || 'browser'})` : `Signed ${row.first_name} ${row.last_name} out remotely (${where}, ${row.browser || 'browser'})`,
    changes: { user: `${row.first_name} ${row.last_name}`, signed_in_to: where, browser: row.browser || null },
  });
  if (own) {
    return req.session.destroy(() => {
      res.clearCookie('srca.sid');
      res.redirect('/sign-in');
    });
  }
  req.flash('success', `${row.first_name} ${row.last_name} was signed out of that session, and their trusted devices were forgotten.`);
  return res.redirect(list);
});

// ---------------------------------------------------------------- roles

// Roles & Permissions is a tab of Users & Access (v0.2); the old address still works.
router.get('/roles', manageUsers, (req, res) => res.redirect('/admin/users?tab=roles'));

// Only an Admin may change what a role can do (SEC-09). The tab itself stays
// readable for anyone who manages users.
router.post('/roles', manageUsers, requireAdmin, async (req, res) => {
  const roles = await knex('role').orderBy('id');
  // The Admin role always keeps every permission, so nobody can lock the
  // organization out of its own admin site.
  const editable = roles.filter((r) => r.code !== 'admin');
  const wanted = new Map();
  for (const role of editable) {
    const update = {};
    // Each box is read by its exact name and counts only when it is "1".
    for (const p of PERMISSIONS) update[p] = req.body[`${role.id}_${p}`] === '1';
    wanted.set(role.id, update);
  }

  // A roles form that arrives with every box of a role empty (a broken or
  // half-loaded page does exactly that) would silently take everything away
  // from that role. It needs a deliberate second step.
  const cleared = editable.filter((r) => PERMISSIONS.some((p) => r[p]) && PERMISSIONS.every((p) => !wanted.get(r.id)[p]));
  if (cleared.length && req.body.confirm_clear !== '1') {
    const fields = { confirm_clear: '1' };
    for (const role of editable) for (const p of PERMISSIONS) if (wanted.get(role.id)[p]) fields[`${role.id}_${p}`] = '1';
    const list = cleared.map((r) => r.label).join(' and ');
    return res.render('admin/users/confirm', {
      title: 'Remove every permission',
      section: 'users',
      heading: `Remove every permission from ${list}?`,
      message: `Saving this would leave the ${list} ${cleared.length === 1 ? 'role' : 'roles'} with no permissions at all. People with only ${cleared.length === 1 ? 'that role' : 'those roles'} could still sign in, but could not edit, review, publish, export or manage anything.`,
      action: '/admin/roles',
      fields,
      button: 'Yes, Remove Them',
      danger: true,
      backHref: '/admin/users?tab=roles',
    });
  }

  let changed = 0;
  await knex.transaction(async (trx) => {
    for (const role of editable) {
      const update = wanted.get(role.id);
      const changes = audit.diff(role, update, PERMISSIONS);
      if (Object.keys(changes).length === 0) continue;
      changed += 1;
      await trx('role').where({ id: role.id }).update(update);
      await audit.log(req, { action: 'update', table: 'core.role', recordId: role.id, summary: `Changed permissions for the ${role.label} role`, changes, trx });
    }
  });
  req.flash('success', changed ? 'Permissions saved.' : 'No changes.');
  return res.redirect('/admin/users?tab=roles');
});

module.exports = router;
