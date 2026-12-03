// v0.6: in HTML emails the logo sits in its own white, rounded, padded box,
// and that box stays white in dark mode (iPhone Mail showed the old logo as a
// hard-edged white rectangle cropped tight to the art).

const path = require('node:path');
const sharp = require('sharp');
const t = require('./lib')(__filename);

t.run(async ({ launch, base, client, signIn }) => {
  const { render } = require('../../src/email/render');
  const mail = await render('auto_reply', { firstName: 'Hannah' });
  const html = mail.html;
  const box = (/<td class="logo-box"[^>]*>/.exec(html) || [''])[0];
  t.check('the logo is inside its own table cell with a white background set as bgcolor and as a style', box.includes('bgcolor="#FFFFFF"') && /background:#FFFFFF/.test(box), box);
  t.check('...with 12 px and 16 px padding and 8 px rounded corners', box.includes('padding:12px 16px') && box.includes('border-radius:8px'), box);
  t.check('...and the logo picture is in that cell', /class="logo-box"[\s\S]{0,400}logo-email@2x\.png/.test(html));
  const dark = (/@media \(prefers-color-scheme: dark\) \{[\s\S]*?\n  \}/.exec(html) || [''])[0];
  t.check('dark mode keeps the box white', /\.logo-box \{ background: #FFFFFF !important; \}/.test(dark), dark.slice(-200));
  t.check('Outlook.com and the Outlook apps are told the same', html.includes('[data-ogsb] .logo-box') && html.includes('[data-ogsc] .logo-box'));
  t.check('the plain-text version is unchanged by this (still has text)', mail.text.trim().length > 40);

  // The picture itself is transparent now: the white comes from the box.
  for (const name of ['logo-email.png', 'logo-email@2x.png']) {
    const { data, info } = await sharp(path.join(__dirname, '../../public/brand', name)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const corner = data[3];
    let solidOnEdge = 0;
    for (let x = 0; x < info.width; x += 1) if (data[x * 4 + 3] > 250 && data[x * 4] > 250 && data[x * 4 + 1] > 250 && data[x * 4 + 2] > 250) solidOnEdge += 1;
    t.check(`${name} has a transparent background (no white rectangle of its own)`, corner === 0 && solidOnEdge < info.width / 2, `corner alpha ${corner}, ${solidOnEdge} white pixels in the top row of ${info.width}`);
  }

  // In a browser, in both color schemes, for every email the instructions name.
  const browser = await launch();
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 420, height: 600 }, colorScheme: scheme });
    const page = await context.newPage();
    for (const name of ['auto_reply', 'invite', 'account_ready', 'donor_update']) {
      const body = (await admin.get(`/admin/email-templates/${name}/html`)).text;
      await page.setContent(body.replace(/src="[^"]*\/brand\//g, `src="${base}/brand/`), { waitUntil: 'load' });
      const seen = await page.evaluate(() => { const b = document.querySelector('.logo-box'); const i = b.querySelector('img'); const r = b.getBoundingClientRect(); const ir = i.getBoundingClientRect(); return { bg: getComputedStyle(b).backgroundColor, head: getComputedStyle(document.querySelector('.head')).backgroundColor, left: ir.left - r.left, top: ir.top - r.top, right: r.right - ir.right, bottom: r.bottom - ir.bottom }; });
      const white = seen.bg === 'rgb(255, 255, 255)';
      const space = seen.left >= 16 && seen.right >= 16 && seen.top >= 12 && seen.bottom >= 12;
      t.check(`${name}, ${scheme} mode: the logo box is white with clear space on every side`, white && space, JSON.stringify(seen));
      if (scheme === 'dark') t.check(`${name}, dark mode: the header around the box is dark`, seen.head !== 'rgb(255, 255, 255)', seen.head);
    }
    await context.close();
  }
});
