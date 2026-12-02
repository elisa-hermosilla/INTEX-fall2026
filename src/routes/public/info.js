// The pages under "Info" in the top bar. In v0.1 these were sections of one
// long /info page; the team asked for separate pages so each has its own
// address and the map can be much larger:
//   /impact               Impact & Results: map and key results charts
//   /stories              Stories (with search, loaded a page at a time)
//   /projects             Projects & Businesses (two tabs)
//   /documents            Documents (called "Accountability" in v0.1)
//   /university-projects  University Projects: the project board
// /info and its old links redirect to the matching new page.
//
// Everything is rendered on the server from published content and the
// report views, so each page reads on the first request with no JavaScript.
// (res.locals.md and excerpt are set by the pages router, which runs first.)

const express = require('express');
const q = require('../../db/queries/public');
const charts = require('../../services/charts');
const exchangeRate = require('../../services/exchange-rate');
const markdown = require('../../services/markdown');

const router = express.Router();

// How many stories the Stories page shows at first and adds with each "Load
// more". Kept on an object so the acceptance script can make it tiny (the
// demo data has only a few stories) without changing any code.
const settings = { storiesPageSize: 12 };
router.settings = settings;

const { fmtNumber, fmtDate } = require('../../view-helpers');

// The text of one map pin's pop-up, built here so the page and the script
// never disagree. v0.3: the map no longer has a list of project cards under
// it (Projects & Businesses is that list), so the pins come from this data.
function mapPoint(p) {
  const isBusiness = p.type === 'business';
  const parts = [];
  // Businesses report employees and revenue, not people served.
  if (!isBusiness || Number(p.people_served) > 0) parts.push(`${fmtNumber(p.people_served)} people served`, `${fmtNumber(p.visits)} visits`);
  if (p.last_updated) parts.push(`Last updated ${fmtDate(p.last_updated)}`);
  return {
    id: p.id,
    lat: Number(p.latitude),
    lng: Number(p.longitude),
    business: isBusiness,
    name: p.name,
    kind: `${p.pillar_name} \u00b7 ${isBusiness ? 'Business' : 'Project'}`,
    place: `${p.village}, ${p.province}`,
    numbers: parts.join(' \u00b7 '),
    photo: p.photo ? `/media/${p.photo.id}/400` : '',
    photoAlt: p.photo ? p.photo.alt || '' : '',
  };
}

// ---------------------------------------------------------------- Impact & Results
router.get('/impact', async (req, res) => {
  const [page, pillars, projects, key] = await Promise.all([q.pageBlocks('info'), q.pillars(), q.projects(), q.keyResults()]);
  // ?project=<id> comes from the map-pin buttons on project and business
  // cards: the map opens with that pin selected. It wins over a pillar filter,
  // which could otherwise hide the very pin that was asked for.
  const wanted = /^\d{1,9}$/.test(String(req.query.project || '')) ? Number(req.query.project) : null;
  const selected = wanted && projects.some((p) => p.id === wanted) ? wanted : null;
  const mapPillar = selected ? null : pillars.find((p) => p.code === req.query.pillar) || null;

  // Charts are small inline SVG drawn here on the server (no chart library),
  // so they cost almost nothing on first load.
  const note = 'From approved field entries.';
  const chartHtml = [
    charts.barChart({ title: 'People served by quarter', data: key.quarters.map((r) => ({ label: charts.quarterLabel(r.quarter_start), value: r.people_served })), asOf: key.asOf, note, categoryLabel: 'Quarter', valueLabel: 'People served' }),
    charts.barChart({ title: 'People employed by SR&C businesses', data: key.employed.map((r) => ({ label: charts.monthLabel(r.month), value: r.employees })), asOf: key.asOf, note, variant: 'alt', categoryLabel: 'Month', valueLabel: 'People employed' }),
    charts.barChart({ title: 'Entries by pillar', data: key.byPillar.map((r) => ({ label: r.pillar_name, value: r.entries })), asOf: key.asOf, note, variant: 'warm', categoryLabel: 'Pillar', valueLabel: 'Approved entries' }),
  ];

  const shown = mapPillar ? projects.filter((p) => p.pillar_code === mapPillar.code) : projects;
  const points = shown.filter((p) => p.latitude !== null && p.longitude !== null).map(mapPoint);
  res.render('public/impact', {
    title: 'Impact & Results',
    description: markdown.excerpt(page.intro.text, 160),
    page, pillars, mapPillar, chartHtml, selected,
    pointCount: points.length,
    // Put in the page as a JSON data block (not a script that runs). "<" is
    // written as \u003c so no project name can close the block early.
    mapData: JSON.stringify(points).replace(/</g, '\\u003c'),
  });
});

// ---------------------------------------------------------------- Stories
// Stories load a page at a time. /stories?page=2 shows pages 1 AND 2, so the
// "Load more" link works as an ordinary link without JavaScript (the visitor
// keeps the stories they had). With JavaScript, load-more.js fetches that same
// address when the link scrolls into view and adds only the new cards.
router.get('/stories', async (req, res) => {
  const search = String(req.query.q || '').trim().slice(0, 100);
  const size = settings.storiesPageSize;
  const pageNo = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), 50);
  // One extra row tells us whether there is anything after this page.
  const [page, rows] = await Promise.all([q.pageBlocks('stories'), q.stories({ q: search, limit: pageNo * size + 1 })]);
  const hasMore = rows.length > pageNo * size;
  const params = new URLSearchParams();
  if (search) params.set('q', search);
  params.set('page', String(pageNo + 1));
  res.render('public/stories', {
    title: 'Stories', description: markdown.excerpt(page.intro.text, 160), page, search,
    stories: rows.slice(0, pageNo * size),
    moreUrl: hasMore ? `/stories?${params}` : null,
  });
});

// ---------------------------------------------------------------- Projects & Businesses
// v0.3: two tabs instead of one long page. The tab is part of the address
// (/projects or /projects?tab=businesses), so the tabs are ordinary links:
// they work without JavaScript, can be bookmarked, and the Back button works.
router.get('/projects', async (req, res) => {
  const tab = req.query.tab === 'businesses' ? 'businesses' : 'projects';
  const [page, all, businesses, rate] = await Promise.all([
    q.pageBlocks('business-profiles'), q.projects(), q.businesses(), exchangeRate.sbdToUsd(),
  ]);
  res.render('public/projects', {
    title: tab === 'businesses' ? 'Businesses' : 'Projects',
    description: 'The projects Solomon Rise & Care Association runs and the small businesses it has started in the Solomon Islands.',
    page, rate, tab,
    // Businesses are also rows in the project table; they get their own tab.
    projects: all.filter((p) => p.type !== 'business'),
    businesses: businesses.map((b) => ({ ...b, revenueUsd: exchangeRate.toUsd(b.monthly_revenue, rate) })),
  });
});

// ---------------------------------------------------------------- Documents
// The files themselves are served by /documents/:id/file (routes/media.js).
router.get('/documents', async (req, res) => {
  const [page, documents] = await Promise.all([q.pageBlocks('documents'), q.documents()]);
  res.render('public/documents', { title: 'Documents', description: markdown.excerpt(page.intro.text, 160), page, documents });
});

// ---------------------------------------------------------------- University Projects
// The project board: open problems, how applying works, and the rubric
// reviewers score against. Each problem's own page (and its apply form) is
// in routes/public/university.js.
router.get('/university-projects', async (req, res) => {
  const [page, problems, rubric] = await Promise.all([q.pageBlocks('university-projects'), q.openProblems(), q.rubricCriteria()]);
  res.render('public/university-projects', { title: 'University Projects', description: markdown.excerpt(page.intro.text, 160), page, problems, rubric });
});

// ---------------------------------------------------------------- old addresses
// /info was one page with sections. A fragment (#stories) never reaches the
// server, so only the query string can tell us what the visitor wanted:
// a story search goes to Stories, anything else to Impact & Results.
router.get('/info', (req, res) => {
  const search = String(req.query.q || '').trim().slice(0, 100);
  if (search) return res.redirect(301, `/stories?q=${encodeURIComponent(search)}`);
  const pillar = String(req.query.pillar || '');
  return res.redirect(301, /^[a-z_]{1,30}$/.test(pillar) ? `/impact?pillar=${pillar}` : '/impact');
});

module.exports = router;
