// Lists the elements that stick out past the right edge of a phone-width
// page, to find what causes sideways scrolling.
// Usage: node tests/overflow.js <email|-> <password|-> <path>
const { startApp, launch, signIn, knex } = require('./helpers');

(async () => {
  const [email, password, p] = process.argv.slice(2);
  const { base, close } = await startApp(3102);
  const browser = await launch();
  const page = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
  if (email !== '-') await signIn(page, base, email, password);
  await page.goto(base + p, { waitUntil: 'networkidle' });
  const found = await page.evaluate(() =>
    [...document.querySelectorAll('body *')]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
      .filter((el) => !el.closest('.table-wrap table'))
      .slice(0, 12)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} right=${Math.round(el.getBoundingClientRect().right)}`)
  );
  console.log(found.join('\n') || 'nothing sticks out');
  await browser.close();
  await close();
  await knex.destroy();
})();
