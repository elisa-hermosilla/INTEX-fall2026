// One-time submission tokens: a form that creates something or sends an email
// is acted on once, however many times it arrives (v0.4, Phase 5).
//
// Why: a double click, the Back button, a retry after a slow response, or a
// second browser tab used to create two inquiries, send a reply three times,
// or email four "assigned to you" notices. The only guard was a script that
// disables the button, and forms must work without JavaScript.
//
// How:
//   1. The page puts a hidden field in the form:      <%- onceField() %>
//      Its value is a random token signed by this server (nothing is stored yet).
//   2. The route claims the token before doing the work:
//        const once = await submitOnce.claim(req.body._once);
//        if (once.repeat) return res.redirect(303, once.result || '/somewhere');
//        ... do the work ...
//        await submitOnce.finish(req.body._once, '/where/the/first/one/went');
//   3. claim() inserts the token's hash into core.form_submission. The
//      database's primary key decides who was first, so two requests arriving
//      in the same millisecond cannot both win.
//
// A repeat is answered like the first request (same redirect), so the person
// just sees the result. A form with no token, or a made-up one, is treated as
// a first submission: an old cached page must still work.
//
// Old rows are removed by `npm run cleanup`.

const crypto = require('node:crypto');
const config = require('../config');
const knex = require('../db/knex');

const sign = (raw) => crypto.createHmac('sha256', config.sessionSecret).update(`once:${raw}`).digest('base64url').slice(0, 22);
const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

/** A new token for one rendering of one form. */
function issue() {
  const raw = crypto.randomBytes(15).toString('base64url');
  return `${raw}.${sign(raw)}`;
}

function valid(token) {
  if (typeof token !== 'string' || token.length > 80) return false;
  const dot = token.indexOf('.');
  if (dot < 1) return false;
  const expected = sign(token.slice(0, dot));
  const given = token.slice(dot + 1);
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/**
 * Claims a token. Returns:
 *   { repeat: false }                   first time (or no usable token): do the work
 *   { repeat: true, result: url|null }  already handled: answer as the first one did
 * Pass `db` (a transaction) to make the claim part of the same transaction as
 * the work, so a failed attempt does not use the token up.
 */
async function claim(token, db = knex) {
  if (!valid(token)) return { repeat: false };
  const inserted = await db('form_submission').insert({ token_hash: hash(token) }).onConflict('token_hash').ignore().returning('token_hash');
  if (inserted.length) return { repeat: false };
  // Someone got there first. If they are still working, wait briefly for
  // their result so both browsers end up on the same page.
  for (let i = 0; i < 20; i += 1) {
    const row = await knex('form_submission').where({ token_hash: hash(token) }).first('result');
    if (!row) return { repeat: false }; // the first attempt failed and rolled back
    if (row.result) return { repeat: true, result: row.result };
    await new Promise((resolve) => { setTimeout(resolve, 150); });
  }
  return { repeat: true, result: null };
}

/** Records where the first submission ended up, for repeats to follow. */
async function finish(token, result, db = knex) {
  if (!valid(token)) return;
  await db('form_submission').where({ token_hash: hash(token) }).update({ result: String(result || '').slice(0, 500) || null });
}

/** Gives a token back after a failed attempt (validation error), so the corrected form can be sent. */
async function release(token, db = knex) {
  if (!valid(token)) return;
  await db('form_submission').where({ token_hash: hash(token) }).whereNull('result').del();
}

module.exports = { issue, valid, claim, finish, release };
