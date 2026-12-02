// LOAD-04: past 500 stories, story pages returned 404 while still listed, the
// list stopped at 600, and "Load more" then reloaded the same page for ever.
// Also (PUB-06): stories dated in the future are not public until that date, a
// story named "2" never takes over story number 2, an old address redirects to
// the current one (through Area C's storyByOldSlug, stubbed here), and the
// no-JavaScript "Load more" link keeps the scroll position.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const t = require('./lib')(__filename);

t.run(async ({ client, sql, knex }) => {
  const web = client();
  const info = require('../../src/routes/public/info');
  info.settings.storiesPageSize = 12;

  // One approved entry with nobody recorded in it: every story built on it is public.
  const entry = (await sql(`select e.id from field.field_entry e join field.review_status rs on rs.id = e.review_status_id and rs.code = 'approved'
                            where not exists (select 1 from field.entry_person p where p.entry_id = e.id) limit 1`))[0];
  const author = (await knex('staff_user').first('id')).id;
  const before = (await sql('select count(*)::int n from report.v_public_story'))[0].n;
  // 520 more stories, oldest first, so the newest have the highest ids and the oldest sort last.
  await sql(`insert into cms.story (title, slug, body, source_entry_id, published_at, created_by)
             select 'Bulk story '||g, 'bulk-story-'||g, 'Body of bulk story '||g, ?, now() - (g || ' hours')::interval, ? from generate_series(1, 520) g`, [entry.id, author]);
  const total = before + 520;
  t.check('there are more than 500 public stories now', (await sql('select count(*)::int n from report.v_public_story'))[0].n === total, String(total));

  // --- story number 501 and beyond open
  const ordered = await sql(`select id, slug from report.v_public_story order by is_featured desc, published_at desc, id desc`);
  const s501 = ordered[500];
  const last = ordered[ordered.length - 1];
  const open501 = await web.get(`/stories/${s501.slug}`);
  t.check('the 501st story opens', open501.status === 200 && open501.text.includes('<h1 class="page-title">'), String(open501.status));
  const openLast = await web.get(`/stories/${last.slug}`);
  t.check('the very last story opens', openLast.status === 200, String(openLast.status));
  const byNumber = await web.get(`/stories/${s501.id}`);
  t.check('a story\'s number leads to its readable address', byNumber.status === 301 && byNumber.location === `/stories/${s501.slug}`, `${byNumber.status} ${byNumber.location}`);

  // --- the list: every story is reachable by following "Load more", and the link never loops
  let url = '/stories';
  const seen = new Set();
  let pages = 0;
  let looped = false;
  const visited = new Set();
  while (url && pages < 200) {
    const noHash = url.split('#')[0];
    if (visited.has(noHash)) { looped = true; break; }
    visited.add(noHash);
    const res = await web.get(noHash);
    for (const m of res.text.matchAll(/data-item="(\d+)"/g)) seen.add(m[1]);
    const next = res.text.match(/<a class="pill-link" href="([^"]+)" data-load-more/);
    url = next ? next[1].replace(/&amp;/g, '&') : null;
    pages += 1;
  }
  t.check('following "Load more" never loops', !looped, `${pages} pages`);
  t.check(`...reaches all ${total} stories (no cap)`, seen.size === total, `${seen.size} of ${total}`);
  t.check('...in the expected number of pages', pages === Math.ceil(total / 12), `${pages} pages`);
  const beyond = await web.get('/stories?page=99999');
  t.check('a page number past the end shows the last page, with no "Load more" link', beyond.status === 200 && !/data-load-more="/.test(beyond.text) && /data-item=/.test(beyond.text));
  const lastPageNo = Math.ceil(total / 12);
  const lastPage = await web.get(`/stories?page=${lastPageNo}`);
  t.check('the last real page has no "Load more" link either', !/data-load-more="/.test(lastPage.text));

  // The no-JavaScript link points at the first new story, so the page keeps its place.
  const first = await web.get('/stories');
  const link = first.text.match(/<a class="pill-link" href="([^"]+)" data-load-more/)[1];
  t.check('the "Load more" link carries an anchor to the first new story', /^\/stories\?page=2#story-\d+$/.test(link), link);
  const anchorId = link.split('#story-')[1];
  const second = await web.get('/stories?page=2');
  t.check('...and that story is on the page (as an element with that id)', second.text.includes(`id="story-${anchorId}"`));
  // The script asks for one page at a time.
  const onlyPage2 = await web.send('GET', '/stories?page=2', { headers: { 'x-requested-with': 'fetch' } });
  const ids2 = [...onlyPage2.text.matchAll(/data-item="(\d+)"/g)].map((m) => m[1]);
  t.check('with the script\'s header the page holds only the new stories (12)', ids2.length === 12 && ids2[0] === anchorId, `${ids2.length}`);

  // --- a numeric slug never shadows a story number
  const victim = ordered[3];
  const [shadow] = await sql(`insert into cms.story (title, slug, body, source_entry_id, published_at, created_by) values ('The shadow story', ?, 'I have a number for a name.', ?, now() - interval '1 minute', ?) returning id`, [String(victim.id), entry.id, author]);
  const victimTitle = (await sql('select title from cms.story where id = ?', [victim.id]))[0].title;
  const shown = await web.get(`/stories/${victim.id}`);
  t.check('/stories/<number> still opens the story with that number, not the one named with it', (shown.status === 301 && shown.location === `/stories/${victim.slug}`) || shown.text.includes(victimTitle), `${shown.status} ${shown.location}`);
  const shadowPage = await web.get(`/stories/${shadow.id}`);
  t.check('the story named with a number is reached by its own number', shadowPage.status === 200 && shadowPage.text.includes('The shadow story'), String(shadowPage.status));
  const list = await web.get('/stories?q=shadow');
  t.check('its link in the list uses its number, not its name', list.text.includes(`href="/stories/${shadow.id}"`) && !list.text.includes(`href="/stories/${victim.id}"`));

  // --- future-dated stories are not public until their date
  await sql(`insert into cms.story (title, slug, body, source_entry_id, published_at, created_by) values ('A story from next week', 'next-week-story', 'Not yet.', ?, now() + interval '3 days', ?)`, [entry.id, author]);
  t.check('a story dated in the future is not in the list', !(await web.get('/stories?q=next+week')).text.includes('A story from next week'));
  t.check('...and its address is 404', (await web.get('/stories/next-week-story')).status === 404);
  t.check('...and the view leaves it out', (await sql(`select count(*)::int n from report.v_public_story where slug = 'next-week-story'`))[0].n === 0);
  await sql(`update cms.story set published_at = now() - interval '1 minute' where slug = 'next-week-story'`);
  t.check('once its date arrives it is public', (await web.get('/stories/next-week-story')).status === 200);

  // --- an old address leads to the current one (Area C's storyByOldSlug; stubbed here)
  const gone = await web.get('/stories/an-old-name');
  t.check('without the stories service an unknown address is a plain 404', gone.status === 404);
  const stub = path.join(os.tmpdir(), `stories-stub-${process.pid}.js`);
  fs.writeFileSync(stub, `exports.storyByOldSlug = async (slug) => (slug === 'an-old-name' ? { slug: '${s501.slug}' } : null);`);
  const original = Module._resolveFilename;
  Module._resolveFilename = function resolve(request, parent, ...rest) {
    if (/services[\\/]stories$/.test(request) && parent && /routes[\\/]public/.test(parent.filename || '')) return stub;
    return original.call(this, request, parent, ...rest);
  };
  const moved = await web.get('/stories/an-old-name');
  t.check('an old story address redirects to the story\'s current address', moved.status === 301 && moved.location === `/stories/${s501.slug}`, `${moved.status} ${moved.location}`);
  t.check('an address that was never a story is still 404', (await web.get('/stories/never-existed')).status === 404);
  Module._resolveFilename = original;
  fs.rmSync(stub, { force: true });
});
