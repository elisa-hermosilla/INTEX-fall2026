// Queries for the public site. Everything here reads live, published data
// only: page blocks, the report views (approved entries, consented photos,
// public stories) and active lookups. Drafts live in cms.content_version and
// are never read here.

const knex = require('../knex');

// A photo is only ever selected through report.v_publishable_photo, so a
// hidden photo, or one showing someone without consent, cannot reach a page.
const PHOTO_JSON = (alias) => `json_build_object('id', ${alias}.id, 'width', ${alias}.width, 'height', ${alias}.height, 'alt', ${alias}.alt_text)`;

// The best public photo for a project: its chosen cover photo if that is
// publishable, otherwise the newest publishable photo from its entries.
//
// v0.4 (LOAD-02): this used to be one subquery per project with
// "where ph.id = p.photo_id or fe.project_id = p.id". An OR across two tables
// cannot use an index, so every project made the database read every entry and
// photo (7 seconds with 200 projects and 100,000 entries). Now there are two
// plain lookups, each of which can use an index:
//   cp  the project's chosen cover photo, by its id (primary key);
//   lp  the newest publishable photo of each project's entries, found in one
//       pass over the photos (index photo_entry_newest_idx on entry_id) and
//       then matched to projects by id.
// The photo is cp when it exists and is publishable, otherwise lp.
// Photos are only ever read through report.v_publishable_photo, so a hidden
// photo, or one showing someone without consent, cannot reach a page.
const LATEST_ENTRY_PHOTO = `(
  select distinct on (fe.project_id) fe.project_id, ph.id, ph.width, ph.height, ph.alt_text
  from v_publishable_photo ph
  join field_entry fe on fe.id = ph.entry_id
  order by fe.project_id, ph.created_at desc, ph.id desc
) as lp on lp.project_id = p.id`;

const PROJECT_PHOTO = `case when coalesce(cp.id, lp.id) is null then null
  else json_build_object('id', coalesce(cp.id, lp.id), 'width', coalesce(cp.width, lp.width), 'height', coalesce(cp.height, lp.height), 'alt', coalesce(cp.alt_text, lp.alt_text)) end as photo`;

/** Adds the two photo lookups to a query whose project table is aliased "p". */
function withProjectPhoto(query) {
  return query.leftJoin('v_publishable_photo as cp', 'cp.id', 'p.photo_id').joinRaw(`left join ${LATEST_ENTRY_PHOTO}`).select(knex.raw(PROJECT_PHOTO));
}

/** All text and photo blocks of one page, keyed by block_key: { key: { text, photo, alt } }. */
async function pageBlocks(slug) {
  const rows = await knex('page_block as b')
    .join('page as pg', 'pg.id', 'b.page_id')
    .leftJoin('v_publishable_photo as ph', 'ph.id', 'b.photo_id')
    .where('pg.slug', slug)
    .select('b.block_key', 'b.text_value', 'b.alt_text', knex.raw(`case when ph.id is null then null else ${PHOTO_JSON('ph')} end as photo`));
  const blocks = {};
  for (const r of rows) {
    blocks[r.block_key] = { text: r.text_value || '', photo: r.photo ? { ...r.photo, alt: r.alt_text || r.photo.alt } : null };
  }
  // Templates can ask for any key without checking it exists.
  return new Proxy(blocks, { get: (target, key) => target[key] || { text: '', photo: null } });
}

/** Home page "Results so far": one row from the report view, with its as-of date. */
function headline() {
  return knex('v_headline_results').first();
}

const pillarPageSlug = (code) => `focus-${code.replace(/_/g, '-')}`;

/** Active pillars with their intro text (from each pillar's page blocks). */
async function pillars() {
  const rows = await knex('pillar').where({ is_active: true }).orderBy('sort_order');
  const intros = await knex('page_block as b').join('page as pg', 'pg.id', 'b.page_id').where('b.block_key', 'intro').whereIn('pg.slug', rows.map((p) => pillarPageSlug(p.code))).select('pg.slug', 'b.text_value');
  return rows.map((p) => ({ ...p, intro: (intros.find((i) => i.slug === pillarPageSlug(p.code)) || {}).text_value || '' }));
}

function pillarResults(pillarId) {
  return knex('v_pillar_results').where({ pillar_id: pillarId }).first();
}

function pillarGoals(pillarId) {
  return knex('pillar_goal').where({ pillar_id: pillarId }).orderBy('sort_order');
}

/** Active projects and businesses, optionally for one pillar, with location, results and a photo. */
function projects({ pillarId = null } = {}) {
  return withProjectPhoto(
    knex('project as p')
      .join('project_type as t', 't.id', 'p.project_type_id')
      .join('pillar as pl', 'pl.id', 'p.pillar_id')
      .join('province as pr', 'pr.id', 'p.province_id')
      // The three numbers of every project in ONE pass over the approved entries
      // (before: three subqueries per project, each reading that project's entries again).
      .leftJoin(knex.raw(`(
        select a.project_id, coalesce(sum(a.people_served), 0)::int as people_served,
               count(*) filter (where a.entry_type = 'visit')::int as visits, max(a.entry_date) as last_updated
        from v_approved_entry a group by a.project_id
      ) as ag on ag.project_id = p.id`))
      .where('p.is_active', true)
      .modify((q) => pillarId && q.where('p.pillar_id', pillarId))
      .orderBy(['p.name', 'p.id'])
      .select(
        'p.id', 'p.name', 'p.slug', 'p.description', 'p.village', 'p.latitude', 'p.longitude', 'p.start_date',
        't.code as type', 'pl.code as pillar_code', 'pl.name as pillar_name', 'pl.slug as pillar_slug', 'pr.name as province',
        knex.raw('coalesce(ag.people_served, 0) as people_served'), knex.raw('coalesce(ag.visits, 0) as visits'), 'ag.last_updated'
      )
  );
}

/**
 * The pins on the Impact map, from report.v_map_points (one pass over the
 * approved entries instead of three subqueries per project), with the same
 * field names projects() uses. Active projects with coordinates only.
 */
function mapPoints({ id = null } = {}) {
  return withProjectPhoto(
    knex('v_map_points as m')
      .join('project as p', 'p.id', 'm.project_id')
      .modify((q) => id && q.where('m.project_id', id))
      .orderBy(['m.name', 'm.project_id'])
      .select('m.project_id as id', 'm.name', 'm.project_type as type', 'm.pillar_code', 'm.pillar_name', 'm.village', 'm.province', 'm.latitude', 'm.longitude', 'm.people_served', 'm.visits', 'm.last_updated', 'm.description', 'p.slug', 'p.start_date', 'p.photo_id as cover_photo_id')
  );
}

/**
 * Everything the map pin pop-up shows for one place (v0.5), from the same
 * public sources as the pages:
 *   - the place itself from report.v_map_points, so only an ACTIVE project or
 *     business with a position can be asked for (anything else is null);
 *   - photos only through report.v_publishable_photo (consent given, not
 *     hidden, entry approved, not waiting for review): the chosen cover photo
 *     first, then the newest photos of its entries, up to `photoLimit`;
 *   - a business's latest approved figures from report.v_business_latest_metrics;
 *   - the newest story through report.v_public_story (published, dated today
 *     or earlier, consent in place).
 * Returns null when the place is not public. Nothing here reads a field entry,
 * photo or person table on its own.
 */
async function placeDetails(id, { photoLimit = 4 } = {}) {
  const place = (await mapPoints({ id }))[0];
  if (!place) return null;
  const isBusiness = place.type === 'business';
  const [cover, entryPhotos, metrics, storyRows] = await Promise.all([
    place.cover_photo_id ? knex('v_publishable_photo as ph').where('ph.id', place.cover_photo_id).select('ph.id', 'ph.width', 'ph.height', 'ph.alt_text') : [],
    knex('v_publishable_photo as ph')
      .join('field_entry as fe', 'fe.id', 'ph.entry_id')
      .where('fe.project_id', id)
      .orderBy([{ column: 'ph.created_at', order: 'desc' }, { column: 'ph.id', order: 'desc' }])
      .limit(photoLimit)
      .select('ph.id', 'ph.width', 'ph.height', 'ph.alt_text'),
    isBusiness ? knex('v_business_latest_metrics').where({ project_id: id }).first() : null,
    knex('v_public_story as s')
      .where('s.project_id', id)
      .orderBy([{ column: 's.published_at', order: 'desc' }, { column: 's.id', order: 'desc' }])
      .limit(1)
      .select(...STORY_CARD_COLUMNS, knex.raw('left(s.body, 1200) as body')),
  ]);
  const seen = new Set();
  const photos = [...cover, ...entryPhotos].filter((ph) => !seen.has(ph.id) && seen.add(ph.id)).slice(0, photoLimit).map((ph) => ({ id: ph.id, width: ph.width, height: ph.height, alt: ph.alt_text || '' }));
  return { place, photos, metrics: metrics || null, story: storyRows[0] || null };
}

/**
 * People served by deactivated (completed) projects. They stay in the totals
 * because they are history, but those projects have no pin on the map, so the
 * Impact page says how many of the people in the headline they account for.
 */
async function completedProjectsPeopleServed({ pillarCode = null } = {}) {
  const row = await knex('v_approved_entry as a')
    .join('project as p', 'p.id', 'a.project_id')
    .where('p.is_active', false)
    .modify((query) => pillarCode && query.where('a.pillar_code', pillarCode))
    .sum({ n: 'a.people_served' })
    .first();
  return Number(row && row.n) || 0;
}

/** SR&C businesses with their latest approved metrics (one business when a slug is given). */
function businesses({ slug = null } = {}) {
  return withProjectPhoto(
    knex('project as p')
      .join('project_type as t', 't.id', 'p.project_type_id')
      .join('province as pr', 'pr.id', 'p.province_id')
      .leftJoin('v_business_latest_metrics as m', 'm.project_id', 'p.id')
      .where({ 'p.is_active': true, 't.code': 'business' })
      .modify((q) => slug && q.where('p.slug', slug))
      .orderBy(['p.name', 'p.id'])
      .select('p.id', 'p.name', 'p.slug', 'p.description', 'p.village', 'p.latitude', 'p.longitude', 'p.start_date', 'pr.name as province', 'm.employees', 'm.monthly_revenue', 'm.entry_date as metrics_date')
  );
}

async function businessBySlug(slug) {
  return (await businesses({ slug }))[0] || null;
}

/** Month-by-month revenue and employees for one business (approved entries only). */
function businessMonthly(projectId) {
  return knex('v_business_monthly_revenue').where({ project_id: projectId }).orderBy('month');
}

/** Monthly revenue rows for every business, grouped by project id: { id: [rows] }. */
async function allBusinessMonthly() {
  const rows = await knex('v_business_monthly_revenue').orderBy(['project_id', 'month']);
  const byProject = {};
  for (const r of rows) (byProject[r.project_id] = byProject[r.project_id] || []).push(r);
  return byProject;
}

// Story photo, and the story columns a list card needs. The body is cut to
// its first 1,200 characters in lists (a card shows about 150), so a page of
// the list does not read every story in full.
const STORY_PHOTO = knex.raw(`case when ph.id is null then null else ${PHOTO_JSON('ph')} end as photo`);
const STORY_CARD_COLUMNS = ['s.id', 's.title', 's.slug', 's.published_at', 's.is_featured', 's.pillar_id', 's.pillar_name', 's.project_name'];

// Search and pillar filter shared by the list and its count.
// Search is a simple "contains" match; the text is bound, never built into SQL.
// Characters that mean something to LIKE are escaped, so "50%" looks for "50%".
function storyFilter({ q = '', pillarId = null } = {}) {
  return (query) => {
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      query.where((w) => w.whereILike('s.title', like).orWhereILike('s.body', like).orWhereILike('s.project_name', like));
    }
    if (pillarId) query.where('s.pillar_id', pillarId);
  };
}

/** How many public stories match (for paging). */
async function storyCount(filter = {}) {
  const row = await knex('v_public_story as s').modify(storyFilter(filter)).count({ n: 's.id' }).first();
  return Number(row.n) || 0;
}

/** Published stories, newest first. Optional search text and pillar. report.v_public_story already leaves out stories dated in the future. */
function stories({ q = '', pillarId = null, limit = 24, offset = 0 } = {}) {
  return knex('v_public_story as s')
    .leftJoin('v_publishable_photo as ph', 'ph.id', 's.photo_id')
    .modify(storyFilter({ q, pillarId }))
    // s.id last, so the order never changes between two requests and a
    // "load more" request cannot skip or repeat a story.
    .orderBy([{ column: 's.is_featured', order: 'desc' }, { column: 's.published_at', order: 'desc' }, { column: 's.id', order: 'desc' }])
    .limit(limit)
    .offset(offset)
    .select(...STORY_CARD_COLUMNS, knex.raw('left(s.body, 1200) as body'), STORY_PHOTO);
}

/**
 * One story, by its address name (slug) or, for old links, its number.
 * LOAD-04: one query for one story. Before, 500 full stories were read and
 * searched in JavaScript, so story 501 onward was "not found".
 * A number is looked up as an id FIRST: a story whose slug is all digits can
 * never take over the address of the story with that id.
 */
async function story(slugOrId) {
  const key = String(slugOrId);
  const one = (where) => knex('v_public_story as s').leftJoin('v_publishable_photo as ph', 'ph.id', 's.photo_id').where(where).first(...STORY_CARD_COLUMNS, 's.body', STORY_PHOTO);
  if (/^[0-9]{1,10}$/.test(key) && Number(key) <= 2147483647) {
    const byId = await one({ 's.id': Number(key) });
    if (byId) return byId;
  }
  return (await one({ 's.slug': key })) || null;
}

function boardMembers() {
  return knex('board_member as b')
    .leftJoin('v_publishable_photo as ph', 'ph.id', 'b.photo_id')
    .where('b.is_active', true)
    .orderBy(['b.sort_order', 'b.full_name'])
    .select('b.id', 'b.full_name', 'b.title', 'b.bio', knex.raw(`case when ph.id is null then null else ${PHOTO_JSON('ph')} end as photo`));
}

function partners() {
  return knex('organization as o')
    .leftJoin('v_publishable_photo as ph', 'ph.id', 'o.logo_photo_id')
    .where('o.is_public_partner', true)
    .whereNull('o.archived_at')
    .orderByRaw('o.partner_sort_order nulls last, o.name')
    .select('o.id', 'o.name', 'o.website', knex.raw(`case when ph.id is null then null else ${PHOTO_JSON('ph')} end as logo`));
}

function documents() {
  return knex('document as d')
    .join('document_type as dt', 'dt.id', 'd.document_type_id')
    .whereNotNull('d.published_at')
    // A document dated in the future is not public until that date (v0.4, PUB-06).
    .where('d.published_at', '<=', knex.fn.now())
    .whereNull('d.archived_at')
    .orderBy([{ column: 'dt.sort_order' }, { column: 'd.year', order: 'desc' }])
    .select('d.id', 'd.title', 'd.year', 'dt.label as type_label');
}

/** Open university problems for the project board. */
function openProblems() {
  return knex('open_problem as o')
    .join('problem_status as s', 's.id', 'o.problem_status_id')
    .join('pillar as pl', 'pl.id', 'o.pillar_id')
    .where('s.code', 'open')
    .whereNull('o.archived_at')
    .orderBy('o.posted_at', 'desc')
    .select('o.id', 'o.title', 'o.skills_needed', 'o.total_funding', 'o.posted_at', 'o.description', 'pl.name as pillar_name', 'pl.slug as pillar_slug');
}

/** The rubric reviewers score applications against (shown on the University Projects page). */
function rubricCriteria() {
  return knex('rubric_criterion').where({ is_active: true }).orderBy('sort_order').select('name', 'description', 'max_points');
}

/** Numbers behind the three Key results charts, plus the latest approval date. */
async function keyResults() {
  const [quarters, employed, byPillar, asOf] = await Promise.all([
    knex('v_people_served_by_quarter').orderBy('quarter_start'),
    // People employed by active SR&C businesses, month by month, with each
    // business's latest report carried forward into months with no report.
    knex('v_people_employed_by_month').orderBy('month'),
    knex('v_entries_by_pillar').orderBy('pillar_id'),
    knex('v_approved_entry').max('reviewed_at as at').first(),
  ]);
  return { quarters, employed, byPillar, asOf: asOf ? asOf.at : null };
}

module.exports = {
  pageBlocks, headline, pillars, pillarResults, pillarGoals, projects, mapPoints, placeDetails, completedProjectsPeopleServed, businesses, businessBySlug, businessMonthly, allBusinessMonthly,
  stories, storyCount, story, boardMembers, partners, documents, openProblems, rubricCriteria, keyResults,
};
