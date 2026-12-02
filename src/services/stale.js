// "Someone else changed this while you were editing" (v0.4, Phase 5).
//
// Two people open the same edit form. The first saves. When the second saves,
// their form still holds the OLD values for every field they did not touch,
// and used to write those back silently, undoing the first person's work.
//
// How it is prevented:
//   1. The form carries the record's version in a hidden field:
//        <%- versionField(record) %>
//   2. The route checks it before saving:
//        if (stale.isStale(current, req.body._version)) {
//          return res.status(409).render(view, { ..., stale: stale.compare(current, submitted, FIELDS) });
//        }
//   3. The view shows views/admin/partials/stale-warning.ejs: their values
//      beside yours, so nothing either person typed is lost. The re-rendered
//      form carries the NEW version, so saving again (after looking) works.
//
// "Version" is the record's updated_at time when the table has one (a
// database trigger keeps it current), or its `version` number. A table with
// neither needs one added in a migration before its form can be protected.

/** The version token for a record: its version number, else its updated_at in milliseconds. */
function versionOf(row) {
  if (!row) return '';
  if (row.version !== undefined && row.version !== null) return `v${row.version}`;
  if (row.updated_at) return `t${new Date(row.updated_at).getTime()}`;
  return '';
}

/** True when the form was opened on an older version than the record has now. */
function isStale(current, submitted) {
  const now = versionOf(current);
  // No version on either side (an old cached page, a table without one):
  // nothing to compare, so the save goes ahead as before.
  if (!now || typeof submitted !== 'string' || submitted === '') return false;
  return submitted !== now;
}

/**
 * The fields where the saved record and the submitted form disagree.
 *   fields: [{ name, label, format? }]  format(value) -> text for display
 * Returns [{ label, theirs, yours }].
 */
function compare(current, submitted, fields) {
  const show = (f, v) => {
    if (v === null || v === undefined) return '';
    return String(f.format ? f.format(v) : v);
  };
  return fields
    .map((f) => ({ label: f.label, theirs: show(f, current[f.name]), yours: show(f, submitted[f.name]) }))
    .filter((row) => row.theirs.trim() !== row.yours.trim());
}

module.exports = { versionOf, isStale, compare };
