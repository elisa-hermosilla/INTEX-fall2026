// Takes screenshots of pages at phone and desktop widths, for a quick visual
// check while building. Not part of the acceptance tests.
//
// Usage: node tests/shots.js <outDir> <email|-> <password|-> <path> [<path> ...]
//   Use "-" for email and password to stay signed out.

const path = require('node:path');
const fs = require('node:fs');
const { startApp, launch, signIn, knex } = require('./helpers');

async function main() {
  const [outDir, email, password, ...paths] = process.argv.slice(2);
  fs.mkdirSync(outDir, { recursive: true });
  const { base, close } = await startApp(Number(process.env.SHOT_PORT) || 3101);
  const browser = await launch();
  try {
    for (const [label, viewport] of [['phone', { width: 390, height: 800 }], ['desktop', { width: 1440, height: 900 }]]) {
      // Reduced motion switches off scroll-in fades, so a full-page capture shows every section.
      const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && console.log(`[console] ${m.text()}`));
      if (email !== '-') await signIn(page, base, email, password);
      for (const p of paths) {
        const res = await page.goto(base + p, { waitUntil: 'networkidle' });
        await page.waitForTimeout(400); // let client-rendered screens settle
        const name = `${p.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'home'}-${label}.png`;
        await page.screenshot({ path: path.join(outDir, name), fullPage: true });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        const landed = new URL(page.url()).pathname;
        console.log(`${res ? res.status() : 200} ${p} [${label}]${landed !== p.split('?')[0].split('#')[0] ? `  <-- landed on ${landed}` : ''}${overflow ? '  <-- page scrolls sideways' : ''}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await close();
    await knex.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
