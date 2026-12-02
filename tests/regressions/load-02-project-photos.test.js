// LOAD-02 (High): /impact and /projects slow down with projects multiplied by
// entries. The project photo lookup had "where ph.id = p.photo_id or
// fe.project_id = p.id": an OR across two tables cannot use an index, so every
// project made the database read every entry and photo (7 seconds at 200
// projects, 100,000 entries and 20,000 photos).
//
// This test builds a smaller copy of that (100 projects, 40,000 entries, 8,000
// photos), runs the OLD query shape next to the new code, and checks that
//   - both choose the same photo and the same numbers for every project,
//   - the new lookup is at least 3 times faster than the old one measured in
//     the same moment (so it fails on the old query shape on any machine),
//   - the pages answer in well under 2 seconds,
//   - /impact is built from report.v_map_points.

const t = require('./lib')(__filename);

t.run(async ({ client, knex }) => {
  const q = require('../../src/db/queries/public');
  const unlimited = (fn) => knex.transaction(async (trx) => { await trx.raw('set local statement_timeout = 0'); return fn(trx); });

  await unlimited(async (trx) => {
    await trx.raw(`insert into core.project (name, project_type_id, pillar_id, description, village, province_id, latitude, longitude, start_date, slug)
      select 'Scale project '||g, (select id from core.project_type where code = case when g % 5 = 0 then 'business' else 'project' end), (select id from core.pillar order by id offset (g % 3) limit 1),
        'A project made for the scale test', 'Village '||g, (select id from core.province order by id offset (g % 9) limit 1), -11 + random()*5, 156 + random()*6, date '2021-01-01', 'scale-project-'||g
      from generate_series(1, 100) g`);
    await trx.raw(`
      with pj as (select array_agg(id order by id) ids, array_agg(project_type_id order by id) types from core.project where name like 'Scale project %'),
           w as (select id from core.staff_user where email = 'field.demo@example.org'),
           ty as (select (select id from field.entry_type where code = 'visit') visit, (select id from field.entry_type where code = 'business_metrics') biz, (select id from field.review_status where code = 'approved') ok, (select id from core.project_type where code = 'business') btype)
      insert into field.field_entry (project_id, entry_type_id, entry_date, people_served, employees, monthly_revenue, note, recorded_by, recorded_at, synced_at, review_status_id, reviewed_by, reviewed_at)
      select pj.ids[1 + (g % 100)], case when pj.types[1 + (g % 100)] = ty.btype then ty.biz else ty.visit end, current_date - ((random()*1000)::int),
        case when pj.types[1 + (g % 100)] = ty.btype then null else (random()*80)::int end, case when pj.types[1 + (g % 100)] = ty.btype then (random()*20)::int else null end,
        case when pj.types[1 + (g % 100)] = ty.btype then (random()*90000)::numeric(12,2) else null end, 'scale entry '||g, w.id, now(), now(), ty.ok, w.id, now()
      from generate_series(1, 40000) g, pj, w, ty`);
    await trx.raw(`insert into core.photo (entry_id, source, file_key, mime_type, size_bytes, width, height, alt_text, upload_status, uploaded_by, uploaded_at, created_at)
      select e.id, 'field', 'photos/scale/'||gen_random_uuid()||'.jpg', 'image/jpeg', 150000, 1600, 1200, 'Scale photo', 'uploaded', e.recorded_by, now(), now() - ((random()*500)||' days')::interval
      from (select id, recorded_by from field.field_entry where note like 'scale entry %' order by random() limit 8000) e`);
    await trx.raw('analyze');
  });

  // --- the old query, as it was before v0.4
  const OLD_PHOTO = `(
    select json_build_object('id', ph.id, 'width', ph.width, 'height', ph.height, 'alt', ph.alt_text)
    from v_publishable_photo ph left join field_entry fe on fe.id = ph.entry_id
    where ph.id = p.photo_id or fe.project_id = p.id
    order by (ph.id = p.photo_id) desc nulls last, ph.created_at desc limit 1) as photo`;
  const oldProjects = () => knex('project as p').where('p.is_active', true).orderBy('p.id')
    .select('p.id', knex.raw('(select coalesce(sum(a.people_served), 0)::int from v_approved_entry a where a.project_id = p.id) as people_served'), knex.raw(OLD_PHOTO));

  let start = Date.now();
  const oldRows = await unlimited((trx) => oldProjects().transacting(trx));
  const oldMs = Date.now() - start;
  start = Date.now();
  const newRows = await q.projects();
  const newMs = Date.now() - start;

  const oldBy = Object.fromEntries(oldRows.map((r) => [r.id, r]));
  const same = newRows.every((r) => Number(r.people_served) === Number(oldBy[r.id].people_served) && (r.photo ? r.photo.id : null) === (oldBy[r.id].photo ? oldBy[r.id].photo.id : null));
  t.check(`the new lookup chooses the same photo and numbers as the old one for all ${newRows.length} projects`, same && newRows.length >= 100);
  t.check(`the new project query is at least 3 times faster than the old one (${newMs} ms against ${oldMs} ms)`, newMs * 3 < oldMs, `${newMs} vs ${oldMs}`);
  t.check('the new project query has no OR across the project and entry tables', !/ph\.id = p\.photo_id or/i.test(String(q.projects().toSQL().sql)));

  // --- the pin data comes from the report view
  const points = await q.mapPoints();
  const viewIds = (await knex('v_map_points').pluck('project_id')).sort((a, b) => a - b);
  t.check('the map pins are exactly the rows of report.v_map_points', JSON.stringify(points.map((p) => p.id).sort((a, b) => a - b)) === JSON.stringify(viewIds), `${points.length} pins`);
  t.check('...and keep the numbers the pop-up shows', points.every((p) => p.people_served !== undefined && p.visits !== undefined && p.village));

  // --- the pages
  const web = client();
  const timed = async (path) => { const s = Date.now(); const res = await web.get(path); return { status: res.status, ms: Date.now() - s, text: res.text }; };
  for (const path of ['/impact', '/projects', '/projects?tab=businesses', '/pillars/education']) {
    const best = Math.min(...[await timed(path), await timed(path), await timed(path)].map((r) => r.ms));
    const res = await timed(path);
    t.check(`GET ${path} answers in under 2 seconds at this scale (${best} ms best of 3)`, res.status === 200 && best < 2000, `${res.status} ${best} ms`);
  }
  const impact = await timed('/impact');
  t.check('the Impact page lists the pins as data for the map', /data-map-points/.test(impact.text) && impact.text.includes('Scale project'));
});
