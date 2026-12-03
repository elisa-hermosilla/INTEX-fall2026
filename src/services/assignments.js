// Who is assigned to which project (core.user_assignment), from either side.
//
// Two pages change the same rows: a user's page ("Assigned projects") and a
// project's page ("Manage Staff"). Both call setAssignments() so the rule is
// written once: only what is new is added and only what is gone is removed.
// Rows that stay are never rewritten, so nothing about them (created_at,
// who sees the project in the field app) is disturbed.
//
// Must be called inside a transaction: pass the transaction as `trx`.

/**
 * @param {object} trx     Knex transaction (every query here uses it).
 * @param {object} side    { userId } to set one user's projects, or
 *                         { projectId } to set one project's users.
 * @param {number[]} wanted the ids that should be assigned afterwards
 *                          (project ids for userId, user ids for projectId).
 * @returns {Promise<{added: number[], removed: number[]}>}
 */
async function setAssignments(trx, side, wanted) {
  const byUser = side.userId !== undefined;
  const fixed = byUser ? { user_id: side.userId } : { project_id: side.projectId };
  const otherColumn = byUser ? 'project_id' : 'user_id';

  const current = (await trx('user_assignment').where(fixed).select(otherColumn)).map((r) => r[otherColumn]);
  const want = [...new Set(wanted)];
  const removed = current.filter((id) => !want.includes(id));
  const added = want.filter((id) => !current.includes(id));

  if (removed.length) await trx('user_assignment').where(fixed).whereIn(otherColumn, removed).del();
  if (added.length) await trx('user_assignment').insert(added.map((id) => ({ ...fixed, [otherColumn]: id })));
  return { added, removed };
}

module.exports = { setAssignments };
