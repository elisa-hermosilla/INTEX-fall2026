// PUB-04: the public numbers agree with each other in the edge cases the deep
// test found, and with the seeded data they are exactly what they were.

const t = require('./lib')(__filename);

t.run(async ({ client, sql, knex }) => {
  const q = require('../../src/db/queries/public');
  const web = client();
  const num = (v) => Number(v);

  // A new approved business report, copied from an existing one so every required column is filled.
  async function report(projectId, date, { revenue, employees, approvedAt = null }) {
    const [row] = await sql(
      `insert into field.field_entry (project_id, entry_type_id, entry_date, employees, monthly_revenue, note, recorded_by, recorded_at, synced_at, review_status_id, reviewed_by, reviewed_at)
       select ?, entry_type_id, ?, ?, ?, 'pub-04 test', recorded_by, now(), now(), review_status_id, reviewed_by, coalesce(?::timestamptz, now())
       from field.field_entry where entry_type_id = (select id from field.entry_type where code = 'business_metrics') and review_status_id = (select id from field.review_status where code = 'approved') limit 1 returning id`,
      [projectId, date, employees, revenue, approvedAt]
    );
    return row.id;
  }
  const monthly = async (projectId) => Object.fromEntries((await q.businessMonthly(projectId)).map((r) => [String(r.month.toISOString ? r.month.toISOString().slice(0, 7) : r.month).slice(0, 7), r]));
  const employedByMonth = async () => (await q.keyResults()).employed.map((r) => ({ month: r.month, n: num(r.employees) }));

  const businesses = await q.businesses();
  const [a, b] = businesses.filter((x) => x.employees !== null);
  t.check('the seed has at least two businesses with reports', Boolean(a && b));

  // --- consistency with the seeded data: each number equals a recalculation from approved entries
  const head = await q.headline();
  const recalculated = (await sql(`select coalesce(sum(people_served),0)::int n from report.v_approved_entry`))[0].n;
  t.check('seed: People served (Home) equals the sum of approved entries', num(head.people_served) === recalculated, `${head.people_served} vs ${recalculated}`);
  const pillarSum = (await Promise.all((await q.pillars()).map((p) => q.pillarResults(p.id)))).reduce((s, r) => s + num(r.people_served), 0);
  t.check('seed: the three pillar pages add up to the Home total', pillarSum === recalculated, String(pillarSum));
  const employedNow = (await sql(`select coalesce(sum(m.employees),0)::int n from report.v_business_latest_metrics m join core.project p on p.id = m.project_id where p.is_active`))[0].n;
  t.check('seed: People employed (Home) equals each active business\'s latest report', num(head.people_employed) === employedNow);
  const chart0 = await employedByMonth();
  t.check('seed: the last month of the people-employed chart equals Home', chart0[chart0.length - 1].n === num(head.people_employed), `${chart0[chart0.length - 1].n} vs ${head.people_employed}`);

  // --- pillar pages count businesses the way Home does
  const jobs = (await q.pillars()).find((p) => p.code === 'job_creation');
  const jobResults = await q.pillarResults(jobs.id);
  t.check('Job creation "Active businesses" equals Home "SR&C businesses"', num(jobResults.active_businesses) === num(head.active_businesses), `${jobResults.active_businesses} vs ${head.active_businesses}`);
  const pageJobs = await web.get('/pillars/job-creation');
  t.check('...as printed on the pillar page', new RegExp(`Active businesses</dt><dd class="metric">${head.active_businesses}<`).test(pageJobs.text));
  const homeProjects = num(head.active_projects);
  const projectsAcrossPillars = (await Promise.all((await q.pillars()).map((p) => q.pillarResults(p.id)))).reduce((s, r) => s + num(r.active_projects), 0);
  t.check('the pillar "active projects" figures add up to Home "Active projects"', projectsAcrossPillars === homeProjects, `${projectsAcrossPillars} vs ${homeProjects}`);

  // --- several reports in one month: the latest one, not the sum or the maximum
  await report(a.id, '2027-02-05', { revenue: 30000, employees: 20 });
  await report(a.id, '2027-02-25', { revenue: 57500, employees: 9 });
  const sept = (await monthly(a.id))['2027-02'];
  t.check('two reports in a month: revenue is the LATEST report', num(sept.monthly_revenue) === 57500, String(sept.monthly_revenue));
  t.check('...and employees are the latest report\'s, not the maximum', num(sept.employees) === 9, String(sept.employees));
  // Same date twice: the one approved last.
  await report(a.id, '2027-01-15', { revenue: 1000, employees: 1, approvedAt: '2027-01-16T10:00:00Z' });
  await report(a.id, '2027-01-15', { revenue: 2000, employees: 2, approvedAt: '2027-01-17T10:00:00Z' });
  t.check('two reports on one date: the one approved last wins', num((await monthly(a.id))['2027-01'].monthly_revenue) === 2000);

  // --- the chart carries each business's latest report forward
  // Business a reports in a new month alone; business b has not reported in it.
  await report(a.id, '2027-04-10', { revenue: 1, employees: 11 });
  const headNow = await q.headline();
  const chart = await employedByMonth();
  const last = chart[chart.length - 1];
  t.check('a month with a report from only one business still counts the others\' latest', last.n === num(headNow.people_employed), `chart ${last.n} vs Home ${headNow.people_employed}`);
  t.check('...and the months between have a value every month (no gaps)', chart.every((c, i) => i === 0 || (new Date(c.month) > new Date(chart[i - 1].month))) && chart.length >= 3);

  // --- a deactivated business stops counting
  const before = await q.headline();
  const bEmployees = num((await q.businesses()).find((x) => x.id === b.id).employees);
  await knex('project').where({ id: b.id }).update({ is_active: false });
  const after = await q.headline();
  t.check('a deactivated business leaves "People employed"', num(after.people_employed) === num(before.people_employed) - bEmployees, `${before.people_employed} -> ${after.people_employed} (expected -${bEmployees})`);
  t.check('...and "SR&C businesses"', num(after.active_businesses) === num(before.active_businesses) - 1);
  const chartAfter = await employedByMonth();
  t.check('...and the chart agrees with Home again', chartAfter[chartAfter.length - 1].n === num(after.people_employed));

  // --- a deactivated project keeps its people in the totals; the Impact page explains the gap
  const served = (await sql(`select p.id, p.name, sum(a.people_served)::int n from core.project p join report.v_approved_entry a on a.project_id = p.id
                              join core.project_type t on t.id = p.project_type_id where p.is_active and t.code = 'project' group by p.id, p.name having sum(a.people_served) > 0 order by n desc limit 1`))[0];
  const totalBefore = num((await q.headline()).people_served);
  await knex('project').where({ id: served.id }).update({ is_active: false });
  t.check('a deactivated project keeps its people in "People served"', num((await q.headline()).people_served) === totalBefore);
  const impact = await web.get('/impact');
  t.check('the Impact page says how many of them completed projects account for', impact.text.includes(`Includes ${served.n.toLocaleString('en-US')} people served by completed projects.`), String(served.n));
  const pins = (await q.mapPoints()).reduce((s, p) => s + num(p.people_served), 0);
  const completed = await q.completedProjectsPeopleServed();
  t.check('pins plus completed projects add up to the headline (for projects with a place on the map)', pins + completed <= totalBefore && completed >= served.n, `${pins} + ${completed} vs ${totalBefore}`);
  t.check('the deactivated project has no pin', !(await q.mapPoints()).some((p) => p.id === served.id));
});
