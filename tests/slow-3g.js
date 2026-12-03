// Measures how long the key pages take to become readable on a slow phone
// connection (v0.7). The client asks that pages used in the Solomon Islands
// are usable on slow 3G, with the main content readable within 5 seconds.
//
// How: real Chrome at phone width, empty cache, with the Chrome DevTools
// "Slow 3G" style limits switched on before the page is asked for:
// 400 kbit/s down and up, 400 ms added to every request.
//
// For each page it records:
//   Readable  when the main heading and the first paragraph are painted and
//             visible (checked on every frame from inside the page)
//   LCP       Largest Contentful Paint, the browser's own "main content is
//             there" mark; on a page with a big photo this is the photo
//   Bytes     everything transferred until the page finished loading
// A page passes when Readable is under 5 seconds.
//
// Usage: node tests/slow-3g.js          (npm run test:slow3g)
// Like the other test scripts it uses whatever database the settings point
// at; run it on the local test database with:
//   node tests/run-local.js slow3g tests/slow-3g.js
//
// Limits: this is Chrome's network emulation on a fast computer, not a real
// phone on a real network. A low-cost phone also needs more time to draw.

const { startApp, launch, knex } = require('./helpers');

const LIMIT_MS = 5000;
const KBPS = 400;
const LATENCY_MS = 400;
const NETWORK = { offline: false, latency: LATENCY_MS, downloadThroughput: (KBPS * 1000) / 8, uploadThroughput: (KBPS * 1000) / 8 };
const PASSWORD = 'SrcaDemo-2026'; // the demo accounts of the local test database

// Public pages: [label, path].
const PUBLIC_PAGES = [['Home', '/'], ['About', '/about'], ['Pillar page', '/pillars/education'], ['Impact', '/impact'], ['Stories', '/stories'], ['Get Involved', '/get-involved'], ['Contact', '/contact']];

// Runs inside the page from its first moment. On every frame it checks
// whether the heading and the paragraph are really visible (drawn, not
// hidden, not faded out by a parent), and notes the first time they are.
function watchReadable({ heading, paragraph }) {
  window.__readable = null;
  window.__lcp = null;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__lcp = entry.startTime;
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (e) { /* older browser: LCP stays empty */ }
  const visible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.5) return false;
    }
    return true;
  };
  const tick = () => {
    if (window.__readable !== null) return;
    const h = document.querySelector(heading);
    const p = paragraph ? document.querySelector(paragraph) : h;
    if (visible(h) && visible(p) && h.textContent.trim()) window.__readable = performance.now();
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Switches the limits on and counts bytes for one page (tab). */
async function throttle(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', NETWORK);
  const counter = { bytes: 0 };
  cdp.on('Network.loadingFinished', (event) => { counter.bytes += event.encodedDataLength; });
  return counter;
}

async function result(page, counter) {
  await page.waitForFunction(() => window.__readable !== null, null, { timeout: 60000 });
  await page.waitForLoadState('load', { timeout: 90000 });
  await page.waitForTimeout(1500); // late requests, and the final LCP value
  const { readable, lcp } = await page.evaluate(() => ({ readable: window.__readable, lcp: window.__lcp }));
  return { readable, lcp, bytes: counter.bytes };
}

async function measurePublic(browser, url) {
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const page = await context.newPage();
  await page.addInitScript(watchReadable, { heading: 'main h1', paragraph: 'main p' });
  const counter = await throttle(context, page);
  const response = await page.goto(url, { waitUntil: 'commit', timeout: 90000 });
  const r = await result(page, counter);
  await context.close();
  return { status: response.status(), ...r };
}

// The field app needs a sign-in. The sign-in itself is done at full speed;
// the limits go on just before the last step, so the first load of the app
// (its page, scripts, styles and data, nothing cached yet) is what is timed.
async function measureApp(browser, base) {
  const email = 'field.demo@example.org';
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const page = await context.newPage();
  await page.addInitScript(watchReadable, { heading: '#screen h1', paragraph: null });
  await page.goto(`${base}/sign-in?next=${encodeURIComponent('/app/')}`);
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
  const row = await knex('email_message').where({ email_type: 'mfa_code', to_email: email }).orderBy('id', 'desc').first();
  await page.fill('#code', row.body.match(/\d{6}/)[0]);
  const counter = await throttle(context, page);
  const started = Date.now();
  await page.click('button[type=submit]');
  await page.waitForURL(/\/app\/?/, { timeout: 90000 });
  const r = await result(page, counter);
  // The app's clock starts when its own page starts; the time for the sign-in
  // answer and the redirect before it is added so the figure is not flattering.
  const beforePage = await page.evaluate((t0) => Math.max(0, performance.timeOrigin - t0), started);
  await context.close();
  return { status: 200, readable: r.readable + beforePage, lcp: r.lcp === null ? null : r.lcp + beforePage, bytes: r.bytes };
}

async function main() {
  const pages = PUBLIC_PAGES;
  const { base, close } = await startApp(Number(process.env.SHOT_PORT) || 3113);
  const browser = await launch();
  const seconds = (ms) => (ms === null || ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(1)} s`);
  let failed = 0;
  try {
    console.log(`Slow 3G: ${KBPS} kbit/s down and up, ${LATENCY_MS} ms latency, empty cache, 390 px wide. Pass: readable in under ${LIMIT_MS / 1000} s.`);
    console.log('Page'.padEnd(26), 'Address'.padEnd(30), 'Readable'.padStart(9), 'LCP'.padStart(8), 'Bytes'.padStart(9), ' Result');
    const rows = [];
    for (const [label, p] of pages) rows.push([label, p, await measurePublic(browser, base + p)]);
    rows.push(['Field app, first screen', '/app/', await measureApp(browser, base)]);
    for (const [label, p, r] of rows) {
      const ok = r.status === 200 && r.readable < LIMIT_MS;
      if (!ok) failed += 1;
      console.log(label.padEnd(26), p.padEnd(30), seconds(r.readable).padStart(9), seconds(r.lcp).padStart(8), `${(r.bytes / 1024).toFixed(0)} KB`.padStart(9), ok ? ' pass' : ` FAIL${r.status === 200 ? '' : ` (status ${r.status})`}`);
    }
  } finally {
    await browser.close();
    await close();
    await knex.destroy();
  }
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
