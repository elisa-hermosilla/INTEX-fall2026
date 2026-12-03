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
const v = require('../../validation');

const router = express.Router();

// How many stories the Stories page shows at first and adds with each "Load
// more". Kept on an object so the acceptance script can make it tiny (the
// demo data has only a few stories) without changing any code.
const settings = { storiesPageSize: 12 };

// A visitor's pillar filter (a code such as "education"), or null.
const pillarCode = (value) => (typeof value === 'string' && /^[a-z_]{1,30}$/.test(value) ? value : null);
router.settings = settings;

const { fmtNumber, fmtDate, placeName } = require('../../view-helpers');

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
    place: placeName(p.village, p.province),
    numbers: parts.join(' \u00b7 '),
    photo: p.photo ? `/media/${p.photo.id}/400` : '',
    photoAlt: p.photo ? p.photo.alt || '' : '',
    // A business has its own page: the no-JavaScript fallback and the shareable address.
    url: isBusiness && p.slug ? `/businesses/${encodeURIComponent(p.slug)}` : '',
  };
}

// ---------------------------------------------------------------- Impact & Results
router.get('/impact', async (req, res) => {
  // The pins come from report.v_map_points (LOAD-02): one pass over the
  // approved entries, not a set of subqueries for every project.
  const [page, pillars, projects, key] = await Promise.all([q.pageBlocks('info'), q.pillars(), q.mapPoints(), q.keyResults()]);
  // ?project=<id> comes from the map-pin buttons on project and business
  // cards: the map opens with that pin selected. It wins over a pillar filter,
  // which could otherwise hide the very pin that was asked for.
  const wanted = v.toId(req.query.project);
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
  // For the chosen pillar only when the map is filtered, so the line matches the pins shown.
  const completedPeople = await q.completedProjectsPeopleServed({ pillarCode: mapPillar ? mapPillar.code : null });
  res.render('public/impact', {
    title: 'Impact & Results',
    description: markdown.excerpt(page.intro.text, 160),
    page, pillars, mapPillar, chartHtml, selected,
    pointCount: points.length,
    // The no-JavaScript page lists the same places, in words.
    placeList: points.map((p) => ({ name: p.name, kind: p.kind, place: p.place, numbers: p.numbers, url: p.url })),
    // "Includes N people served by completed projects": those projects are history
    // and stay in the totals, but have no pin, so this reconciles the pins with the headline.
    completedPeople,
    projectsLink: mapPillar ? `/projects?pillar=${mapPillar.code}` : '/projects',
    // Put in the page as a JSON data block (not a script that runs). "<" is
    // written as \u003c so no project name can close the block early.
    mapData: JSON.stringify(points).replace(/</g, '\\u003c'),
  });
});

// ---------------------------------------------------------------- Impact map: one pin's details
// v0.5: clicking a pin opens a pop-up (modal) that map.js fills from this small
// JSON route when it opens, so the map page does not carry every place's
// photos, text and story up front.
//
// Only public data leaves here. q.placeDetails reads the same public views as
// the pages (report.v_map_points, v_publishable_photo, v_public_story,
// v_business_latest_metrics): an inactive place, a photo without consent or
// still waiting for review, and a story that is unpublished or dated in the
// future are simply not in it. An id that is not plain digits, or that is not a
// public place, is a 404 with a small JSON body (never a 500).
router.get('/impact/pin/:id', async (req, res) => {
  const id = v.toId(req.params.id);
  const details = id ? await q.placeDetails(id) : null;
  res.set('Cache-Control', 'public, max-age=60'); // same minute as the pages
  if (!details) return res.status(404).json({ error: 'not_found' });
  const { place, photos, metrics, story } = details;
  const isBusiness = place.type === 'business';
  const numbers = [];
  if (!isBusiness || Number(place.people_served) > 0) numbers.push({ label: 'People served', value: fmtNumber(place.people_served) });
  if (isBusiness) {
    numbers.push({ label: 'People employed', value: metrics && metrics.employees !== null ? fmtNumber(metrics.employees) : 'Not yet reported' });
    numbers.push({ label: 'Started', value: place.start_date ? fmtDate(place.start_date) : 'Date to come' });
    // There is no "progress toward self-sustaining" figure in the data (a team
    // decision: nothing public is typed in by hand), so none is shown.
  }
  return res.json({
    id: place.id,
    business: isBusiness,
    kind: isBusiness ? 'Business' : 'Project',
    name: place.name,
    place: placeName(place.village, place.province),
    pillar: place.pillar_name,
    // Rendered by the same Markdown that renders the pages (raw HTML is escaped).
    descriptionHtml: markdown.render(place.description),
    photos: photos.map((ph, i) => ({ src: `/media/${ph.id}/${i === 0 ? 800 : 400}`, width: ph.width, height: ph.height, alt: ph.alt })),
    numbers,
    story: story ? { title: story.title, excerpt: markdown.excerpt(story.body, 220), url: res.locals.storyPath(story) } : null,
    profileUrl: isBusiness && place.slug ? `/businesses/${encodeURIComponent(place.slug)}` : '',
  });
});

// ---------------------------------------------------------------- Stories
// Stories load a page at a time. /stories?page=2 shows pages 1 AND 2, so the
// "Load more" link works as an ordinary link without JavaScript (the visitor
// keeps the stories they had). With JavaScript, load-more.js fetches that same
// address when the link scrolls into view and adds only the new cards.
//
// v0.4 (LOAD-04): there is no cap on the number of pages (it used to stop at
// page 50, hiding every story after the 600th, and "Load more" then reloaded
// the same page for ever). Whatever page number is asked for is clamped to the
// last real page, and the "Load more" link exists only when a story follows
// the ones shown, so it can never loop.
//   - Without JavaScript the page shows pages 1 to N, and the link carries an
//     anchor to the first new story, so the page does not jump back to the top.
//   - load-more.js asks for the same address with the header
//     "X-Requested-With: fetch" and gets ONLY page N, so a long list does not
//     cost more with every click.
router.get('/stories', async (req, res) => {
  const searchField = v.text(req.query.q, { max: 100 });
  const search = searchField.error ? String(req.query.q || '').trim().slice(0, 100) : searchField.value;
  const size = settings.storiesPageSize;
  const wanted = v.toId(req.query.page) || 1;
  const onlyThisPage = req.get('x-requested-with') === 'fetch';
  const total = await q.storyCount({ q: search });
  // A page number past the end shows the last page instead of an empty list.
  const lastPage = Math.max(1, Math.ceil(total / size));
  const pageNo = Math.min(wanted, lastPage);
  // One extra row (the first story after this page) gives the anchor for "Load more".
  const rows = await (onlyThisPage ? q.stories({ q: search, limit: size + 1, offset: (pageNo - 1) * size }) : q.stories({ q: search, limit: pageNo * size + 1 }));
  const page = await q.pageBlocks('stories');
  const shownUpTo = onlyThisPage ? size : pageNo * size;
  const hasMore = rows.length > shownUpTo;
  const params = new URLSearchParams();
  if (search) params.set('q', search);
  params.set('page', String(pageNo + 1));
  const shown = rows.slice(0, shownUpTo);
  res.render('public/stories', {
    title: 'Stories', description: markdown.excerpt(page.intro.text, 160), page, search,
    stories: shown,
    // The first story that will be new after "Load more": the row we fetched as a look-ahead.
    firstNewId: hasMore ? rows[shownUpTo].id : null,
    moreUrl: hasMore ? `/stories?${params}#story-${rows[shownUpTo].id}` : null,
  });
});

// ---------------------------------------------------------------- Projects & Businesses
// v0.3: two tabs instead of one long page. The tab is part of the address
// (/projects or /projects?tab=businesses), so the tabs are ordinary links:
// they work without JavaScript, can be bookmarked, and the Back button works.
router.get('/projects', async (req, res) => {
  const tab = req.query.tab === 'businesses' ? 'businesses' : 'projects';
  const pillar = pillarCode(req.query.pillar);
  const [page, all, businesses] = await Promise.all([q.pageBlocks('business-profiles'), q.projects(), q.businesses()]);
  // The exchange rate is asked for only when this page shows a dollar amount
  // (PUB-05): the Businesses tab, when a business has reported revenue. The
  // Projects tab shows none, so it never waits for the rate service.
  const showsDollars = tab === 'businesses' && businesses.some((b) => b.monthly_revenue !== null);
  const rate = showsDollars ? await exchangeRate.sbdToUsd() : null;
  const byPillar = (list) => (pillar ? list.filter((p) => p.pillar_code === pillar) : list);
  const projectList = byPillar(all.filter((p) => p.type !== 'business'));
  // A business row has no pillar code of its own in businesses(); match it through the project list.
  const pillarOfBusiness = new Map(all.map((p) => [p.id, p.pillar_code]));
  const businessList = (pillar ? businesses.filter((b) => pillarOfBusiness.get(b.id) === pillar) : businesses).map((b) => ({ ...b, revenueUsd: exchangeRate.toUsd(b.monthly_revenue, rate) }));
  res.render('public/projects', {
    title: tab === 'businesses' ? 'Businesses' : 'Projects',
    // Each tab has its own description (PUB-06).
    description: tab === 'businesses'
      ? 'The small businesses Solomon Rise & Care Association has started in the Solomon Islands, how many people each one employs and what it earns.'
      : 'The community projects Solomon Rise & Care Association runs in the Solomon Islands, with the people served and the visits made.',
    page, rate, tab, pillar,
    // Businesses are also rows in the project table; they get their own tab.
    projects: projectList,
    businesses: businessList,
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
