// Draft, publish and version history for everything staff edit on the
// public site (team decision "Versioning = live tables + snapshots").
//
//   - The live tables hold only published values. The public site reads
//     nothing else, so a draft can never leak.
//   - cms.content_version stores every draft and every past version as a
//     JSON snapshot. There is at most one draft per record.
//   - Publish copies the draft snapshot into the live rows in one
//     transaction. Restore copies an old snapshot into a new draft.
//
// A snapshot is a flat object keyed by field name:
//   text / Markdown fields   a string
//   photo fields             { photo_id, alt }
//   list fields              an array of strings
//   checkbox fields          true / false

const knex = require('../db/knex');
const audit = require('./audit');

// Each pillar's public text lives on its "Focus area" page.
const FOCUS_PAGE = { education: 'focus-education', basic_needs: 'focus-basic-needs', job_creation: 'focus-job-creation' };
const focusSlug = (code) => FOCUS_PAGE[code] || `focus-${String(code).replace(/_/g, '-')}`;

const photoValue = (photoId, alt) => ({ photo_id: photoId || null, alt: alt || '' });
const isPhoto = (v) => v && typeof v === 'object' && !Array.isArray(v) && 'photo_id' in v;

async function photoAlt(db, photoId) {
  if (!photoId) return '';
  const row = await db('photo').where({ id: photoId }).first('alt_text');
  return (row && row.alt_text) || '';
}

// Alt text for project, board and story photos is kept on the photo itself.
async function saveAlt(trx, value) {
  if (isPhoto(value) && value.photo_id && value.alt) await trx('photo').where({ id: value.photo_id }).update({ alt_text: value.alt.slice(0, 255) });
}

async function pageBlocks(db, pageId) {
  const rows = await db('page_block').where({ page_id: pageId }).orderBy('sort_order');
  const data = {};
  for (const b of rows) data[b.block_key] = b.block_key.endsWith('_photo') ? photoValue(b.photo_id, b.alt_text) : b.text_value || '';
  return data;
}

async function writeBlocks(trx, pageId, data) {
  for (const [key, value] of Object.entries(data)) {
    const fields = isPhoto(value) ? { photo_id: value.photo_id, alt_text: value.alt ? value.alt.slice(0, 255) : null } : { text_value: value };
    const updated = await trx('page_block').where({ page_id: pageId, block_key: key }).update(fields);
    if (!updated) {
      const last = await trx('page_block').where({ page_id: pageId }).max('sort_order as n').first();
      await trx('page_block').insert({ page_id: pageId, block_key: key, sort_order: (last.n || 0) + 1, ...fields });
    }
  }
}

// How each kind of content is read from, and written to, its live tables.
const TYPES = {
  page: {
    table: 'cms.page',
    async name(db, id) {
      const row = await db('page').where({ id }).first('title');
      return row ? `the ${row.title} page` : null;
    },
    live: (db, id) => pageBlocks(db, id),
    apply: (trx, id, data) => writeBlocks(trx, id, data),
  },

  pillar: {
    table: 'core.pillar',
    async name(db, id) {
      const row = await db('pillar').where({ id }).first('name');
      return row ? `the ${row.name} focus area` : null;
    },
    async live(db, id) {
      const pillar = await db('pillar').where({ id }).first();
      const page = await db('page').where({ slug: focusSlug(pillar.code) }).first('id');
      const blocks = page ? await pageBlocks(db, page.id) : {};
      const goals = await db('pillar_goal').where({ pillar_id: id }).orderBy(['sort_order', 'id']).pluck('goal_text');
      return { intro: blocks.intro || '', pillar_photo: blocks.pillar_photo || photoValue(null, ''), goals };
    },
    async apply(trx, id, data) {
      const pillar = await trx('pillar').where({ id }).first();
      let page = await trx('page').where({ slug: focusSlug(pillar.code) }).first('id');
      if (!page) {
        const last = await trx('page').max('sort_order as n').first();
        [page] = await trx('page').insert({ slug: focusSlug(pillar.code), title: `Focus area: ${pillar.name}`, sort_order: (last.n || 0) + 1 }).returning('id');
      }
      await writeBlocks(trx, page.id, { intro: data.intro || '', pillar_photo: data.pillar_photo || photoValue(null, '') });
      // Goals: reuse the existing rows in order, add extra ones, drop the surplus.
      const existing = await trx('pillar_goal').where({ pillar_id: id }).orderBy(['sort_order', 'id']);
      const goals = data.goals || [];
      for (let i = 0; i < goals.length; i += 1) {
        if (existing[i]) await trx('pillar_goal').where({ id: existing[i].id }).update({ goal_text: goals[i], sort_order: i + 1 });
        else await trx('pillar_goal').insert({ pillar_id: id, goal_text: goals[i], sort_order: i + 1 });
      }
      const surplus = existing.slice(goals.length).map((g) => g.id);
      if (surplus.length) await trx('pillar_goal').whereIn('id', surplus).del();
    },
  },

  project: {
    table: 'core.project',
    async name(db, id) {
      const row = await db('project').where({ id }).first('name');
      return row ? row.name : null;
    },
    async live(db, id) {
      const row = await db('project').where({ id }).first();
      return { description: row.description || '', photo: photoValue(row.photo_id, await photoAlt(db, row.photo_id)) };
    },
    async apply(trx, id, data) {
      await trx('project').where({ id }).update({ description: data.description || null, photo_id: data.photo ? data.photo.photo_id : null });
      await saveAlt(trx, data.photo);
    },
  },

  board_member: {
    table: 'cms.board_member',
    async name(db, id) {
      const row = await db('board_member').where({ id }).first('full_name');
      return row ? `board member ${row.full_name}` : null;
    },
    async live(db, id) {
      const row = await db('board_member').where({ id }).first();
      return { full_name: row.full_name, title: row.title, bio: row.bio || '', photo: photoValue(row.photo_id, await photoAlt(db, row.photo_id)) };
    },
    async apply(trx, id, data) {
      await trx('board_member').where({ id }).update({ full_name: data.full_name, title: data.title, bio: data.bio || null, photo_id: data.photo ? data.photo.photo_id : null });
      await saveAlt(trx, data.photo);
    },
  },

  story: {
    table: 'cms.story',
    async name(db, id) {
      const row = await db('story').where({ id }).first('title');
      return row ? `the story "${row.title}"` : null;
    },
    // A story that was never published has no "published version" to keep.
    async isPublished(db, id) {
      const row = await db('story').where({ id }).first('published_at');
      return Boolean(row && row.published_at);
    },
    async live(db, id) {
      const row = await db('story').where({ id }).first();
      return { title: row.title, slug: row.slug, body: row.body, photo: photoValue(row.photo_id, await photoAlt(db, row.photo_id)), is_featured: row.is_featured };
    },
    async apply(trx, id, data) {
      // Only one story is featured on the home page at a time.
      if (data.is_featured) await trx('story').whereNot({ id }).update({ is_featured: false });
      const row = await trx('story').where({ id }).first('published_at');
      await trx('story')
        .where({ id })
        .update({
          title: data.title,
          slug: data.slug,
          body: data.body,
          photo_id: data.photo ? data.photo.photo_id : null,
          is_featured: Boolean(data.is_featured),
          published_at: row.published_at || trx.fn.now(),
        });
      await saveAlt(trx, data.photo);
    },
  },
};

const versions = (db, type, id) => db('content_version').where({ content_type: type, record_id: id });

/** The published values, read from the live tables. */
function getLive(type, id) {
  return TYPES[type].live(knex, id);
}

/** The draft row for a record, or undefined. */
function getDraft(type, id) {
  return versions(knex, type, id).where({ status: 'draft' }).first();
}

/** What an editor should see: the draft if there is one, otherwise the live values. */
async function current(type, id) {
  const [live, draft] = await Promise.all([getLive(type, id), getDraft(type, id)]);
  return { live, draft: draft || null, data: draft ? { ...live, ...draft.data } : live };
}

/** Ids of the records of one type that have an unpublished draft. */
function draftIds(type) {
  return knex('content_version').where({ content_type: type, status: 'draft' }).pluck('record_id');
}

// ---------------------------------------------------------------- comparing values
// JSON with keys in a fixed order, so two equal values always compare equal
// whatever order their keys were built in.
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  return JSON.stringify(value === undefined ? null : value);
}
const same = (a, b) => stable(a) === stable(b);

/** The names of the fields in `data` whose value differs from `base`. */
function changedFields(base, data) {
  return Object.keys(data).filter((k) => !same((base || {})[k], data[k]));
}

// One save at a time per record. Without it, two people saving a never-edited
// page at the same moment both tried to create "version 1" and one hit the
// version_no unique constraint (a 500). The lock is released at the end of the
// transaction.
function lock(trx, type, id) {
  return trx.raw('select pg_advisory_xact_lock(hashtext(?), ?)', [`content:${type}`, id]);
}

/**
 * Creates or updates the single draft for a record. The first time a
 * record is edited, its current published values are saved as version 1 so
 * the original can always be restored.
 *
 * Two ways to call it:
 *   saveDraft(type, id, wholeSnapshot, req)                    replaces the draft (stories, restore)
 *   saveDraft(type, id, fields, req, { overlay: true })        lays only these fields over the latest
 *                                                              state, read inside the lock, so saving
 *                                                              one section never undoes another
 *                                                              person's save of a different section
 * Returns false when an overlay changes nothing (no draft is written), else true.
 *
 * Each draft remembers the published values it started from (base_data) and,
 * for every field, who last changed it and when (field_log): publishing needs
 * the first, the confirm step and the banner need the second.
 */
async function saveDraft(type, id, data, req, { action = 'update', note = 'Saved a draft of', overlay = false } = {}) {
  const T = TYPES[type];
  return knex.transaction(async (trx) => {
    await lock(trx, type, id);
    const existing = await versions(trx, type, id).orderBy('version_no');
    let nextNo = existing.length ? existing[existing.length - 1].version_no + 1 : 1;
    const published = T.isPublished ? await T.isPublished(trx, id) : true;
    if (existing.length === 0 && published) {
      await trx('content_version').insert({ content_type: type, record_id: id, version_no: nextNo, data: JSON.stringify(await T.live(trx, id)), status: 'published', created_by: req.user.id, published_at: trx.fn.now() });
      nextNo += 1;
    }
    const draft = existing.find((v) => v.status === 'draft');
    const live = await T.live(trx, id);
    const before = draft ? { ...live, ...draft.data } : live;
    const after = overlay ? { ...before, ...data } : data;
    if (overlay && same(before, after)) return false;

    const now = new Date().toISOString();
    const log = { ...(draft ? draft.field_log : {}) };
    for (const key of changedFields(before, after)) log[key] = { by: req.user.id, at: now };
    if (draft) {
      await trx('content_version').where({ id: draft.id }).update({ data: JSON.stringify(after), field_log: JSON.stringify(log), edit_no: draft.edit_no + 1, created_by: req.user.id, created_at: trx.fn.now() });
    } else {
      await trx('content_version').insert({ content_type: type, record_id: id, version_no: nextNo, data: JSON.stringify(after), base_data: JSON.stringify(live), field_log: JSON.stringify(log), status: 'draft', created_by: req.user.id });
    }
    await audit.log(req, { action, table: T.table, recordId: id, summary: `${note} ${await T.name(trx, id)}`, trx });
    return true;
  });
}

/**
 * Publishes the draft: copies it into the live tables, marks it published
 * and archives the version it replaces. Returns false when there is no draft.
 *
 * Only the fields the draft CHANGED, compared with the published values it
 * started from, are applied (v0.4, SITE-03). Before, the whole draft was laid
 * over the live record, so publishing an old draft of a board member's
 * biography put back the old title that someone had corrected in Manage Data
 * in the meantime. A field changed elsewhere since the draft began is kept.
 * (A draft made before v0.4 has no starting point recorded; it applies every
 * field, as it always did.)
 */
async function publish(type, id, req) {
  const T = TYPES[type];
  return knex.transaction(async (trx) => {
    await lock(trx, type, id);
    const draft = await versions(trx, type, id).where({ status: 'draft' }).first();
    if (!draft) return false;
    const before = await T.live(trx, id);
    const mine = draft.base_data ? changedFields(draft.base_data, draft.data) : Object.keys(draft.data);
    const data = { ...before };
    for (const key of mine) data[key] = draft.data[key];
    await T.apply(trx, id, data);
    await versions(trx, type, id).where({ status: 'published' }).update({ status: 'archived' });
    // The version keeps what actually went live (the merge), so history and
    // Restore show the truth.
    await trx('content_version').where({ id: draft.id }).update({ status: 'published', data: JSON.stringify(data), published_by: req.user.id, published_at: trx.fn.now() });
    // Old and new values for the audit log (photos by id, lists joined).
    const flat = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, isPhoto(v) ? v.photo_id : Array.isArray(v) ? v.join(' | ') : v]));
    await audit.log(req, {
      action: 'publish',
      table: T.table,
      recordId: id,
      summary: `Published version ${draft.version_no} of ${await T.name(trx, id)}`,
      changes: audit.diff(flat(before), flat(data), Object.keys(data)),
      trx,
    });
    return true;
  });
}

/**
 * What publishing the draft would publish, field by field (v0.4, SITE-04):
 * [{ name, by (staff id), byName (first name), at (Date) }], for the confirm
 * step and the banner. Empty when there is no draft.
 */
async function draftChanges(type, id) {
  const draft = await getDraft(type, id);
  if (!draft) return { draft: null, fields: [] };
  const names = draft.base_data ? changedFields(draft.base_data, draft.data) : Object.keys(draft.data);
  const log = draft.field_log || {};
  const ids = [...new Set(names.map((n) => (log[n] ? log[n].by : draft.created_by)))];
  const people = ids.length ? await knex('staff_user').whereIn('id', ids).select('id', 'first_name') : [];
  const firstName = Object.fromEntries(people.map((p) => [p.id, p.first_name]));
  return {
    draft,
    fields: names.map((name) => {
      const entry = log[name];
      const by = entry ? entry.by : draft.created_by;
      return { name, by, byName: firstName[by] || 'Someone', at: new Date(entry ? entry.at : draft.created_at) };
    }),
  };
}

/** Makes an old version the new draft. Returns false if the version does not belong to the record. */
async function restore(type, id, versionId, req) {
  const version = await versions(knex, type, id).where({ id: versionId }).whereNot({ status: 'draft' }).first();
  if (!version) return false;
  await saveDraft(type, id, version.data, req, { action: 'restore', note: `Restored version ${version.version_no} as a draft of` });
  return true;
}

/** Deletes the draft. Allowed because a draft was never published. */
async function discardDraft(type, id, req) {
  const T = TYPES[type];
  const deleted = await versions(knex, type, id).where({ status: 'draft' }).del();
  if (deleted) await audit.log(req, { action: 'delete', table: T.table, recordId: id, summary: `Discarded the draft of ${await T.name(knex, id)}` });
  return Boolean(deleted);
}

/** Every version of a record, newest first, with who made and published it. */
function history(type, id) {
  return knex('content_version as v')
    .leftJoin('staff_user as c', 'c.id', 'v.created_by')
    .leftJoin('staff_user as p', 'p.id', 'v.published_by')
    .where({ 'v.content_type': type, 'v.record_id': id })
    .orderBy('v.version_no', 'desc')
    .select('v.id', 'v.version_no', 'v.status', 'v.created_at', 'v.published_at', knex.raw("c.first_name || ' ' || left(c.last_name, 1) || '.' as created_name"), knex.raw("p.first_name || ' ' || left(p.last_name, 1) || '.' as published_name"));
}

module.exports = { getLive, getDraft, current, draftIds, draftChanges, saveDraft, publish, restore, discardDraft, history, changedFields, same, stable, focusSlug, isPhoto, photoValue };
