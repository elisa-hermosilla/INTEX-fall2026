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
const PROJECT_PHOTO = `(
  select ${PHOTO_JSON('ph')}
  from v_publishable_photo ph
  left join field_entry fe on fe.id = ph.entry_id
  where ph.id = p.photo_id or fe.project_id = p.id
  order by (ph.id = p.photo_id) desc nulls last, ph.created_at desc
  limit 1
) as photo`;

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
  return knex('project as p')
    .join('project_type as t', 't.id', 'p.project_type_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .join('province as pr', 'pr.id', 'p.province_id')
    .where('p.is_active', true)
    .modify((q) => pillarId && q.where('p.pillar_id', pillarId))
    .orderBy('p.name')
    .select(
      'p.id', 'p.name', 'p.slug', 'p.description', 'p.village', 'p.latitude', 'p.longitude', 'p.start_date',
      't.code as type', 'pl.code as pillar_code', 'pl.name as pillar_name', 'pl.slug as pillar_slug', 'pr.name as province',
      knex.raw('(select coalesce(sum(a.people_served), 0)::int from v_approved_entry a where a.project_id = p.id) as people_served'),
      knex.raw("(select count(*)::int from v_approved_entry a where a.project_id = p.id and a.entry_type = 'visit') as visits"),
      knex.raw('(select max(a.entry_date) from v_approved_entry a where a.project_id = p.id) as last_updated'),
      knex.raw(PROJECT_PHOTO)
    );
}

/** SR&C businesses with their latest approved metrics. */
function businesses() {
  return knex('project as p')
    .join('project_type as t', 't.id', 'p.project_type_id')
    .join('province as pr', 'pr.id', 'p.province_id')
    .leftJoin('v_business_latest_metrics as m', 'm.project_id', 'p.id')
    .where({ 'p.is_active': true, 't.code': 'business' })
    .orderBy('p.name')
    .select('p.id', 'p.name', 'p.slug', 'p.description', 'p.village', 'p.latitude', 'p.longitude', 'p.start_date', 'pr.name as province', 'm.employees', 'm.monthly_revenue', 'm.entry_date as metrics_date', knex.raw(PROJECT_PHOTO));
}

async function businessBySlug(slug) {
  const list = await businesses();
  return list.find((b) => b.slug === slug) || null;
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

/** Published stories, newest first. Optional search text and pillar. */
function stories({ q = '', pillarId = null, limit = 24, offset = 0 } = {}) {
  return knex('v_public_story as s')
    .leftJoin('v_publishable_photo as ph', 'ph.id', 's.photo_id')
    .modify((query) => {
      // Search is a simple "contains" match; the text is bound, never built into SQL.
      if (q) query.where((w) => w.whereILike('s.title', `%${q}%`).orWhereILike('s.body', `%${q}%`).orWhereILike('s.project_name', `%${q}%`));
      if (pillarId) query.where('s.pillar_id', pillarId);
    })
    // s.id last, so the order never changes between two requests and a
    // "load more" request cannot skip or repeat a story.
    .orderBy([{ column: 's.is_featured', order: 'desc' }, { column: 's.published_at', order: 'desc' }, { column: 's.id', order: 'desc' }])
    .limit(limit)
    .offset(offset)
    .select('s.id', 's.title', 's.slug', 's.body', 's.published_at', 's.is_featured', 's.pillar_id', 's.pillar_name', 's.project_name', knex.raw(`case when ph.id is null then null else ${PHOTO_JSON('ph')} end as photo`));
}

/** One story by slug (or by number, for old links). */
async function story(slugOrId) {
  const all = await stories({ limit: 500 });
  return all.find((s) => s.slug === slugOrId || String(s.id) === slugOrId) || null;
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
    // People employed across all SR&C businesses, month by month.
    knex('v_business_monthly_revenue').select('month').sum('employees as employees').groupBy('month').orderBy('month'),
    knex('v_entries_by_pillar').orderBy('pillar_id'),
    knex('v_approved_entry').max('reviewed_at as at').first(),
  ]);
  return { quarters, employed, byPillar, asOf: asOf ? asOf.at : null };
}

module.exports = {
  pageBlocks, headline, pillars, pillarResults, pillarGoals, projects, businesses, businessBySlug, businessMonthly, allBusinessMonthly,
  stories, story, boardMembers, partners, documents, openProblems, rubricCriteria, keyResults,
};
