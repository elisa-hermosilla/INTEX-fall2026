// SITE-01: every field the editor treats as Markdown is rendered as Markdown on
// the public site, and its meta description is plain text.
//
// Before, page introductions and the Home opening text printed "intro **bold**"
// with the asterisks, in the page and in the meta description.
//
// Two checks:
//   1. the definitions in src/routes/admin/site.js against the public templates:
//      no `markdown` field may be printed with <%= %> (escaped plain text);
//   2. a real page: bold in the Home opening text and a page introduction comes
//      out as <strong>, and the meta description has no asterisks.

const fs = require('node:fs');
const path = require('node:path');
const t = require('./lib')(__filename);

// Every .ejs file under views/public.
function templates(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) templates(full, out);
    else if (entry.name.endsWith('.ejs')) out.push(full);
  }
  return out;
}

t.run(async ({ client, sql }) => {
  // --- 1. definitions against templates
  const site = require('../../src/routes/admin/site');
  const names = site.markdownFieldNames();
  t.check('the field definitions list Markdown fields', names.length >= 8 && names.includes('hero_intro') && names.includes('intro'), names.join(', '));

  const root = path.join(__dirname, '..', '..', 'views', 'public');
  const offenders = [];
  for (const file of templates(root)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const name of names) {
      // <%= something.name %> or <%= something.name.text %>: escaped, so Markdown shows as typed.
      const printed = new RegExp(`<%=\\s*[^%]*\\.${name}(?:\\.text)?\\s*%>`, 'g');
      // The University Projects page prints a rubric criterion's "description",
      // a plain-text field in Manage Data that only shares the name.
      if (name === 'description' && file.endsWith('university-projects.ejs')) continue;
      if (printed.test(text)) offenders.push(`${path.relative(root, file)}: ${name}`);
    }
  }
  t.check('no Markdown field is printed as plain text in a public template', offenders.length === 0, offenders.join('; '));

  // --- images in page text only from this site (ENT-11)
  t.check('an image from another site is not shown in page text', !require('../../src/services/markdown').render('![tracker](https://evil.example/t.png)').includes('<img'));
  t.check('an image from this site still is', require('../../src/services/markdown').render('![photo](/media/00000000-0000-4000-8000-000000000000/800)').includes('<img'));

  // --- 2. a real page
  await sql(`update cms.page_block set text_value = 'Opening with **bold words** and a [link](https://example.org).' where block_key = 'hero_intro' and page_id = (select id from cms.page where slug = 'home')`);
  await sql(`update cms.page_block set text_value = 'About intro with **strong** text.' where block_key = 'intro' and page_id = (select id from cms.page where slug = 'about')`);
  const anon = client();
  const home = await anon.get('/');
  t.check('Home shows the opening text as Markdown (<strong>)', home.text.includes('<strong>bold words</strong>') && !home.text.includes('**bold words**'));
  const meta = (home.text.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '';
  t.check('the meta description is plain text, with no asterisks or brackets', meta.includes('Opening with bold words and a link.') && !/[*\[\]]/.test(meta), meta);
  const about = await anon.get('/about');
  t.check('About shows its introduction as Markdown', about.text.includes('<strong>strong</strong>') && !about.text.includes('**strong**'));
  const impact = await anon.get('/impact');
  t.check('another page that has an introduction still renders', impact.status === 200 && impact.text.includes('class="prose lead"'), String(impact.status));
});
