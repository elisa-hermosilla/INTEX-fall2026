// SITE-02: the visual editor must not change text nobody touched, and one
// Enter must show as a line break on the public site.
//
// Before:
//   - Markdown rendered with breaks: false, so a line, Enter, another line was
//     run together as one paragraph on the public page;
//   - a hard line break ("Line one" + two spaces + newline + "Line two") came
//     back from the editor as "Line oneLine two";
//   - a bare web address with underscores came back as x\_y\_z, which broke
//     the public link.
//
// The test loads the tester's round-trip sample (fixtures/roundtrip-sample.md,
// copied from the findings evidence) AND every Markdown text in the seeded
// database into the real editor, takes the Markdown back and compares what the
// public site would show for the text before and after. They must be equal.
// It also checks that the seeded content shows the same as before the change
// apart from the intended line breaks.

const fs = require('node:fs');
const path = require('node:path');
const MarkdownIt = require('markdown-it');
const t = require('./lib')(__filename);

t.run(async ({ base, launch, sql, helpers, PASSWORD }) => {
  const markdown = require('../../src/services/markdown');
  const sample = fs.readFileSync(path.join(__dirname, 'fixtures', 'roundtrip-sample.md'), 'utf8');

  // --- one Enter is a line break
  t.check('one Enter shows as a line break', markdown.render('first line\nsecond line').includes('first line<br>\nsecond line'));
  t.check('a blank line is still a new paragraph', markdown.render('one\n\ntwo').includes('<p>one</p>') && markdown.render('one\n\ntwo').includes('<p>two</p>'));

  // --- every seeded Markdown text
  const texts = [];
  const add = (label, value) => { if (value && String(value).trim()) texts.push({ label, value: String(value) }); };
  for (const r of await sql(`select p.slug || '/' || b.block_key as label, b.text_value as v from cms.page_block b join cms.page p on p.id = b.page_id where b.text_value is not null`)) add(r.label, r.v);
  for (const r of await sql('select \'board \' || id as label, bio as v from cms.board_member')) add(r.label, r.v);
  for (const r of await sql('select \'project \' || id as label, description as v from core.project')) add(r.label, r.v);
  for (const r of await sql('select \'story \' || id as label, body as v from cms.story')) add(r.label, r.v);
  t.check('the seed has Markdown content to compare', texts.length >= 20, `${texts.length} texts`);

  // The seeded content renders the same as before apart from the intended line breaks.
  const before = new MarkdownIt({ html: false, linkify: true, breaks: false, typographer: true });
  const changed = texts.filter((x) => markdown.render(x.value).replace(/<br>\n/g, '\n') !== before.render(x.value));
  t.check('seeded content renders as before, apart from line breaks', changed.length === 0, changed.map((x) => x.label).join(', '));
  const withNewBreaks = texts.filter((x) => markdown.render(x.value) !== before.render(x.value));
  console.log(`NOTE  ${withNewBreaks.length} of ${texts.length} seeded texts now show a line break where a single Enter was typed: ${withNewBreaks.map((x) => x.label).join(', ') || 'none'}`);

  // --- the real editor
  const pageId = (await sql(`select id from cms.page where slug = 'privacy'`))[0].id;
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await helpers.signIn(page, base, 'admin.demo@example.org', PASSWORD);
  await page.goto(`${base}/admin/site/page/${pageId}/body`);
  await page.waitForSelector('.toastui-editor-ww-container [contenteditable="true"]');

  const all = [{ label: 'tester sample', value: sample }, ...texts];
  const back = await page.evaluate((items) => {
    const area = document.getElementById('f_body');
    return items.map((item) => {
      // Load exactly as the editor does, then take its Markdown back exactly as it keeps it.
      area.richEditor.setMarkdown(window.srcaMdSanitize.toEditor(item.value));
      return window.srcaMdSanitize.fromEditor(area.richEditor.getMarkdown());
    });
  }, all);

  const different = [];
  all.forEach((item, i) => {
    const expected = markdown.render(markdown.forEditor(item.value));
    const got = markdown.render(back[i]);
    if (expected !== got) different.push({ label: item.label, expected: expected.slice(0, 300), got: got.slice(0, 300) });
  });
  t.check('untouched text comes back from the editor showing the same on the site', different.length === 0, different.map((d) => d.label).join(', '));
  different.slice(0, 3).forEach((d) => console.log(`DIFF ${d.label}\n  expected ${JSON.stringify(d.expected)}\n  got      ${JSON.stringify(d.got)}`));

  // The two named defects, on their own.
  const hardBreak = back[0].includes('Line one\nLine two after hard break');
  t.check('a hard line break keeps its two lines', hardBreak, JSON.stringify(back[0].match(/Line one[\s\S]{0,30}/)));
  t.check('a web address with underscores keeps them (no backslashes)', back[0].includes('https://example.org/x_y_z') && !back[0].includes('x\\_y'));
});
