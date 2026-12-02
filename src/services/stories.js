// Stories: web address names ("slugs") and the checks on story text
// (v0.4). The admin story routes (src/routes/admin/stories.js) use all of
// it; the public story route uses storyByOldSlug().
//
// Web address names:
//   - A story's current name is cms.story.slug.
//   - When it changes, a database trigger writes the old name to
//     cms.story_slug_history, so /stories/<old name> can be redirected
//     (PUB-06). A name in that table is never given to a different story:
//     otherwise an old link would silently open the wrong story.
//   - A name made only of digits is never used, because /stories/123 also
//     means "the story with id 123".

const knex = require('../db/knex');
const v = require('../validation');

const NUMERIC = /^[0-9]+$/;

/**
 * For the public route: where a story that used to live at this web address
 * name lives now.
 *   storyByOldSlug('old-name') -> { slug: 'current-name' } or null
 * The caller redirects (301) to /stories/<slug>. Whether that story is
 * public is decided there, as for any story address. A value that is not a
 * possible slug is simply "not found".
 */
async function storyByOldSlug(slug) {
  if (typeof slug !== 'string' || slug.length === 0 || slug.length > 120) return null;
  const row = await knex('story_slug_history as h').join('story as s', 's.id', 'h.story_id').where('h.slug', slug.toLowerCase()).first('s.slug');
  return row ? { slug: row.slug } : null;
}

/** The web address name a title or typed name becomes. Never empty, never only digits. */
function toSlug(wanted) {
  return v.slugify(wanted, 'story');
}

/**
 * Who else holds a web address name: another story's live name, another
 * story's unpublished draft, or another story's old name. Returns a short
 * description for a message, or null when the name is free for this story.
 * { drafts: false } leaves other stories' drafts out: at the moment of
 * publishing, the first story to go live with a name gets it.
 */
async function slugTakenBy(slug, storyId, db = knex, { drafts = true } = {}) {
  const other = (q) => (storyId ? q.whereNot('s.id', storyId) : q);
  const live = await other(db('story as s').where('s.slug', slug)).first('s.title');
  if (live) return `the story "${live.title}"`;
  // Two drafts that want the same name would collide when the second is published (ERR-04).
  const draft = !drafts ? null : await other(db('content_version as cv').join('story as s', 's.id', 'cv.record_id').where({ 'cv.content_type': 'story', 'cv.status': 'draft' }).whereRaw("cv.data->>'slug' = ?", [slug])).first('s.title');
  if (draft) return `a draft of the story "${draft.title}"`;
  const old = await other(db('story_slug_history as h').join('story as s', 's.id', 'h.story_id').where('h.slug', slug)).first('s.title');
  if (old) return `an earlier address of the story "${old.title}"`;
  return null;
}

/** A free web address name based on `wanted` (adds -2, -3 ... when taken). */
async function uniqueSlug(wanted, storyId, db = knex) {
  const base = toSlug(wanted);
  let slug = base;
  for (let n = 2; n < 50; n += 1) {
    if (!NUMERIC.test(slug) && !(await slugTakenBy(slug, storyId, db))) return slug;
    slug = `${base.slice(0, 110)}-${n}`;
  }
  return `${base.slice(0, 100)}-${Date.now().toString(36)}`;
}

/**
 * Images in story text must come from this site (ENT-11): the site's content
 * security policy blocks pictures from anywhere else, so visitors would see a
 * broken image. Returns the addresses that are not allowed (empty = fine).
 * Allowed: a path on this site, such as /media/<id>/800.
 */
function outsideImages(markdownText) {
  const found = [];
  const text = String(markdownText || '');
  // ![alt](address "title") and reference definitions used by ![alt][ref].
  for (const m of text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]*)>?[^)]*\)/g)) found.push(m[1]);
  if (/!\[[^\]]*\]\[[^\]]*\]/.test(text)) for (const m of text.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm)) found.push(m[1]);
  const local = (address) => /^\/(?!\/)/.test(address) && !address.includes('\\');
  return [...new Set(found.filter((address) => !local(address)))];
}

module.exports = { storyByOldSlug, toSlug, slugTakenBy, uniqueSlug, outsideImages };
