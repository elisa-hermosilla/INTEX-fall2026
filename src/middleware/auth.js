// Who is signed in, and what they may do. Permissions are checked on the
// server for every route using the yes/no columns on core.role; a user with
// several roles gets the union of their permissions.

const knex = require('../db/knex');

const PERMISSIONS = ['can_edit_crm', 'can_review_entries', 'can_publish', 'can_export', 'can_manage_users'];
const ADMIN_SITE_ROLES = ['admin', 'editor', 'viewer'];
const FIELD_ROLE = 'field_staff';

/** Loads a staff user with their role codes and combined permissions. */
async function findUser(where) {
  const user = await knex('staff_user').where(where).first();
  if (!user) return null;
  const roles = await knex('user_role').join('role', 'role.id', 'user_role.role_id').where({ user_id: user.id }).andWhere('role.is_active', true).select('role.*');
  const can = {};
  for (const p of PERMISSIONS) can[p] = roles.some((r) => r[p]);
  const codes = roles.map((r) => r.code);
  return {
    ...user,
    name: `${user.first_name} ${user.last_name}`.trim(),
    initials: `${user.first_name[0] || ''}${user.last_name[0] || ''}`.toUpperCase(),
    roles: codes,
    roleLabels: roles.map((r) => r.label),
    can,
    isAdmin: codes.includes('admin'),
    // Field staff alone get the phone app only, never the admin site.
    hasAdminAccess: codes.some((c) => ADMIN_SITE_ROLES.includes(c)),
    // The field app is only for people who hold the Field staff role (v0.3).
    // An admin who should record entries is given that role as well.
    hasFieldAccess: codes.includes(FIELD_ROLE),
  };
}

// Runs on every request after the session middleware.
async function loadUser(req, res, next) {
  req.user = null;
  res.locals.user = null;
  const sess = req.session;
  if (!sess || !sess.userId) return next();

  const user = await findUser({ id: sess.userId, is_active: true });
  // A sign-in an admin ended remotely stops working on its next request.
  const signIn = sess.signInId ? await knex('sign_in').where({ id: sess.signInId }).first('ended_at', 'last_seen_at', 'end_reason') : null;
  if (!user || (signIn && signIn.ended_at)) {
    // Remember WHY the session stopped, for this one request. The field app's
    // API passes it on, so a phone whose session an admin ended (a lost
    // phone) can clear the data it holds (see routes/app, SEC-11).
    req.sessionEnded = !user ? 'deactivated' : signIn.end_reason || 'ended';
    return sess.destroy(() => next());
  }

  req.user = user;
  req.sessionKind = sess.kind || 'admin';
  res.locals.user = user;

  // Record activity at most once a minute to avoid a write on every request.
  const stale = !signIn || Date.now() - new Date(signIn.last_seen_at).getTime() > 60_000;
  if (stale) {
    knex('staff_user').where({ id: user.id }).update({ last_active_at: knex.fn.now() }).catch(() => {});
    if (sess.signInId) knex('sign_in').where({ id: sess.signInId }).update({ last_seen_at: knex.fn.now() }).catch(() => {});
  }
  return next();
}

function signInUrl(req) {
  return `/sign-in?next=${encodeURIComponent(req.originalUrl)}`;
}

function forbidden(res, message) {
  return res.status(403).render('error', {
    title: 'Not allowed',
    heading: 'You do not have access to this',
    message: message || 'Your role does not include this action. Ask an SR&C admin if you need it.',
  });
}

/** Admin site: signed in through the admin sign-in, with an admin-site role. */
function requireAdminSite(req, res, next) {
  if (!req.user) return res.redirect(signInUrl(req));
  // Two different people land here, so two different messages (AUTH-03): field
  // staff are pointed to the app (the error page adds a link to it); an account
  // with no role at all is told so, once, instead of being sent to a site that refuses it.
  if (!req.user.hasAdminAccess) return forbidden(res, req.user.hasFieldAccess ? 'Field staff accounts use the SR&C app, not the admin site.' : 'Your account has no role yet. Ask an SR&C admin.');
  // A 30-day field app session must not double as an admin session.
  if (req.sessionKind !== 'admin') return res.redirect(signInUrl(req));
  return next();
}

/** One of the permission columns on core.role, for example requirePermission('can_publish'). */
function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user) return res.redirect(signInUrl(req));
    if (!req.user.can[permission]) return forbidden(res);
    return next();
  };
}

/** Admin role only (Manage data, Audit log, erase, restore). */
function requireAdmin(req, res, next) {
  if (!req.user) return res.redirect(signInUrl(req));
  if (!req.user.isAdmin) return forbidden(res);
  return next();
}

module.exports = { findUser, loadUser, requireAdminSite, requirePermission, requireAdmin, forbidden, PERMISSIONS };
