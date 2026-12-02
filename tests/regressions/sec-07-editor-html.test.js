// SEC-07: HTML typed by a field worker must not become live elements in the
// admin visual editor. The note from the finding holds an <img onerror>, a
// fixed-position overlay with a link, a javascript: link and an image from
// another site. Before the fix every one of them became a real element in the
// admin page; the content security policy was the only barrier.
//
// Layer 1: the text is cleaned of raw HTML, unsafe links and outside images
// before the editor gets it (src/services/markdown.js forEditor, and the same
// code in the browser, public/js/md-sanitize.js).
// Layer 2: the editor's own sanitizer.
// Layer 3 (not tested here, unchanged): the content security policy.

const t = require('./lib')(__filename);

const NOTE = [
  'First line of the note.',
  '',
  '<img src="x" onerror="window.__pwned=1">',
  '',
  '<div style="position:fixed;top:0;left:0;width:100%;height:100%;background:red"><a href="https://evil.example/login">Sign in again</a></div>',
  '',
  '[click me](javascript:window.__pwned=2)',
  '',
  '![tracker](https://evil.example/track.png)',
  '',
  'Safe **bold** text and a [good link](https://example.org/page).',
].join('\n');

t.run(async ({ base, launch, sql, helpers, PASSWORD }) => {
  const markdown = require('../../src/services/markdown');

  // --- layer 1 on the server: the text handed to the editor
  const cleaned = markdown.forEditor(NOTE);
  t.check('the server removes the <img> and the overlay <div>', !/<img|<div|onerror|position:fixed/i.test(cleaned), JSON.stringify(cleaned.slice(0, 200)));
  t.check('...the javascript: link and the outside image', !/javascript:|evil\.example\/track/i.test(cleaned));
  t.check('...but keeps Markdown formatting and a normal link', cleaned.includes('**bold**') && cleaned.includes('[good link](https://example.org/page)'));
  t.check('an autolink, inline code and a code block are left alone', markdown.forEditor('<https://example.org> and `<b>` ok\n\n```\n<script>x</script>\n```').includes('<script>x</script>') && markdown.forEditor('<https://example.org>').includes('<https://example.org>'));

  // --- in the real admin page
  await sql(`update cms.page_block set text_value = ? where block_key = 'body' and page_id = (select id from cms.page where slug = 'privacy')`, [NOTE]);
  const pageId = (await sql(`select id from cms.page where slug = 'privacy'`))[0].id;
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await helpers.signIn(page, base, 'admin.demo@example.org', PASSWORD);
  await page.goto(`${base}/admin/site/page/${pageId}/body`);
  await page.waitForSelector('.toastui-editor-ww-container [contenteditable="true"]');

  const found = () => page.evaluate(() => {
    const scope = document.querySelector('.rich-editor');
    return {
      // An image with an address that is not on this site (an image with no address loads nothing).
      images: [...scope.querySelectorAll('img[src]')].filter((i) => !i.getAttribute('src').startsWith('/')).length,
      fixed: [...document.querySelectorAll('body *')].filter((el) => getComputedStyle(el).position === 'fixed' && !el.classList.contains('toastui-editor-pseudo-clipboard') && !el.closest('.unsaved-bar') && !el.closest('dialog') && !el.closest('.staff-sidebar, header, nav, .skip-link')).map((el) => el.tagName + '.' + el.className).slice(0, 5),
      scriptLinks: scope.querySelectorAll('a[href^="javascript:" i]').length,
      outsideLinks: [...scope.querySelectorAll('a')].filter((a) => /evil\.example/.test(a.getAttribute('href') || '')).length,
      handlers: [...scope.querySelectorAll('*')].filter((el) => [...el.attributes].some((a) => /^on/i.test(a.name))).length,
      goodLink: scope.querySelectorAll('a[href="https://example.org/page"]').length,
      bold: scope.querySelectorAll('strong').length,
      pwned: window.__pwned || 0,
    };
  });
  let got = await found();
  t.check('no <img> became an element in the editor', got.images === 0, JSON.stringify(got));
  t.check('no fixed-position element was created', got.fixed.length === 0, got.fixed.join(', '));
  t.check('no javascript: link, outside link or event handler exists', got.scriptLinks === 0 && got.outsideLinks === 0 && got.handlers === 0 && got.pwned === 0);
  t.check('the Markdown formatting survived (bold, normal link)', got.bold >= 1 && got.goodLink >= 1);

  // --- layer 2: even if raw HTML reaches the editor another way (a bug in
  // layer 1), the editor's own sanitizer keeps it from becoming elements. The
  // text goes straight to the editor here, skipping the cleaning step.
  await page.evaluate((note) => {
    document.getElementById('f_body').richEditor.setMarkdown(note);
  }, NOTE);
  await page.waitForTimeout(300);
  got = await found();
  t.check('raw HTML given straight to the editor does not become elements either', got.images === 0 && got.fixed.length === 0 && got.scriptLinks === 0 && got.handlers === 0 && got.pwned === 0, JSON.stringify(got));
  // (An ordinary https link inside the HTML is still a link: that is formatting, not an attack. The overlay around it is gone.)
});
