// Measures first-load page weight: every byte transferred (compressed, as a
// visitor's phone would receive it) when a page is opened with an empty
// cache. The budget for the field app and every public page is 1 MB.
//
// Usage: node tests/page-weight.js [path ...]
//   Defaults to the field app and the main public pages.

const { startApp, launch, knex } = require('./helpers');

const BUDGET = 1024 * 1024;
// The story and business addresses are filled in from the demo data at run time.
const DEFAULT_PATHS = ['/app/', '/', '/about', '/get-involved', '/contact', '/impact', '/stories', '/projects', '/documents', '/university-projects', '/privacy', '/projects?tab=businesses', '/pillars/education', '/pillars/basic-human-needs', 'STORY', 'BUSINESS'];

async function measure(browser, url) {
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const page = await context.newPage();
  // The Chrome DevTools protocol reports the real size of each response on the wire.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  let bytes = 0;
  let requests = 0;
  cdp.on('Network.loadingFinished', (event) => {
    bytes += event.encodedDataLength;
    requests += 1;
  });
  // 'load' plus a pause rather than 'networkidle', which never settles while a
  // service worker is installing.
  const response = await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(1500);
  // Give the service worker time to finish downloading the app's files.
  if (url.includes('/app/')) {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForTimeout(2500);
  }
  await context.close();
  return { status: response.status(), bytes, requests };
}

async function main() {
  let paths = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_PATHS;
  // One real story page and one real business page, whatever the seed called them.
  const story = await knex('v_public_story').orderBy('published_at', 'desc').first('slug');
  const business = await knex('project as p').join('project_type as t', 't.id', 'p.project_type_id').where({ 't.code': 'business', 'p.is_active': true }).orderBy('p.name').first('p.slug');
  paths = paths.map((p) => (p === 'STORY' ? story && `/stories/${story.slug}` : p === 'BUSINESS' ? business && `/businesses/${business.slug}` : p)).filter(Boolean);
  const { base, close } = await startApp(Number(process.env.SHOT_PORT) || 3112);
  const browser = await launch();
  let over = 0;
  try {
    console.log('Page'.padEnd(34), 'Status', 'Requests', 'Transferred');
    for (const p of paths) {
      const r = await measure(browser, base + p);
      const kb = `${(r.bytes / 1024).toFixed(0)} KB`;
      if (r.bytes > BUDGET) over += 1;
      console.log(p.padEnd(34), String(r.status).padEnd(6), String(r.requests).padEnd(8), kb.padStart(8), r.bytes > BUDGET ? ' OVER 1 MB' : ' ok');
    }
  } finally {
    await browser.close();
    await close();
    await knex.destroy();
  }
  if (over) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
