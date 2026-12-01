// Append-only audit log: who changed, published, exported or erased what.
// Call audit.log() from every route that writes.

const knex = require('../db/knex');

/**
 * req      the Express request (gives the user and IP), or null for system actions
 * action   short verb: create, update, archive, restore, delete, publish, erase,
 *          export_csv, approve_entry, reject_entry, withdraw_consent, sign_in ...
 * table    schema-qualified table name, for example "crm.contact"
 * recordId id of the changed row (int or uuid)
 * summary  one human-readable sentence shown on the Audit log page
 * changes  optional { field: [oldValue, newValue] } or any JSON detail
 * trx      optional Knex transaction, so the log row commits with the change
 */
async function log(req, { action, table, recordId = null, summary = null, changes = null, userId, trx }) {
  const [schemaName, tableName] = table.includes('.') ? table.split('.') : ['core', table];
  const db = trx || knex;
  await db('audit_log').insert({
    user_id: userId !== undefined ? userId : (req && req.user && req.user.id) || null,
    action,
    schema_name: schemaName,
    table_name: tableName,
    record_id: recordId === null ? null : String(recordId),
    summary,
    changes: changes ? JSON.stringify(changes) : null,
    ip: (req && req.ip) || null,
  });
}

/**
 * Builds the { field: [old, new] } object for an edit, keeping only fields
 * that really changed. Values are compared as strings so 5 and "5" match.
 */
function diff(before, after, fields) {
  const changes = {};
  for (const field of fields) {
    const a = before[field] === undefined ? null : before[field];
    const b = after[field] === undefined ? null : after[field];
    const same = (a === null || a === '') && (b === null || b === '') ? true : String(norm(a)) === String(norm(b));
    if (!same) changes[field] = [a, b];
  }
  return changes;
}

// Dates come back from Postgres as Date objects; compare them by day or instant.
function norm(v) {
  if (v instanceof Date) return v.toISOString();
  return v;
}

module.exports = { log, diff };
