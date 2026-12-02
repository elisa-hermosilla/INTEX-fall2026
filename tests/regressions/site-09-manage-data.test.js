// Manage Data, Projects & Businesses and the Audit Log (Area E).
//
//   CRM-03 / SITE-09  a record that points at a deactivated value keeps it and
//                     shows it as "(deactivated)"; deactivated values are not
//                     offered for new choices.
//   Stale forms       a Manage Data save over someone else's newer save is not written.
//   ERR-02..06        huge and odd ids, impossible dates, odd numbers, coordinates
//                     only as a pair, over-long text refused, duplicates and names
//                     with no Latin letters give a message, not a 500.
//   SITE-09           a failed save stores no photo; replacing a document's file
//                     deletes the old one; PDFs are checked fully; the Emails
//                     filter has the two new types; /projects/:id/active takes
//                     only 0 or 1; the duplicate-name error is on the name.
//   LOAD-09 / SITE-08 lists are paged at 50; the Audit Log's "Load more" is one
//                     batch, continued by a cursor, so new rows never repeat.
//   PUB-06            a document dated in the future is not public yet.

const t = require('./lib')(__filename);

const unescape = (s) => String(s).replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

// A small but complete PDF (header, one page, cross-reference table, trailer, end marker).
function makePdf(label = 'x') {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>',
    `<< /Length ${label.length + 30} >>\nstream\nBT /F1 12 Tf 20 100 Td (${label}) Tj ET\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const csrf = async (path) => (await admin.get(path)).text.match(/name="_csrf" value="([^"]*)"/)[1];
  const field = (html, name) => { const m = html.match(new RegExp(`name="${name}" value="([^"]*)"`)); return m ? unescape(m[1]) : ''; };

  // Multipart POST with optional files.
  const boundary = '----e9';
  async function post(path, fields, files = {}) {
    const parts = Object.entries(fields).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
    const head = Buffer.from(parts.join(''), 'utf8');
    const fileParts = Object.entries(files).map(([name, f]) => Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`), f.data, Buffer.from('\r\n')]));
    const body = Buffer.concat([head, ...fileParts, Buffer.from(`--${boundary}--\r\n`)]);
    return admin.send('POST', path, { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body });
  }

  // ---------------------------------------------------------------- ids
  for (const path of ['/admin/data/provinces/999999', '/admin/data/provinces/0x1', '/admin/data/provinces/1e0', '/admin/data/projects/99999999999', '/admin/data/regions/70000', '/admin/projects/99999999999']) {
    const res = await admin.get(path);
    t.check(`GET ${path} is a 404, not a crash`, res.status === 404, String(res.status));
  }
  const tok = await csrf('/admin/data/provinces');
  t.check('a huge id on a save is a 404', (await post('/admin/data/provinces/999999', { _csrf: tok, name: 'X' })).status === 404);

  // ---------------------------------------------------------------- deactivated values (CRM-03, SITE-09)
  const project = (await sql('select p.id, p.name, p.province_id, pr.name as province from core.project p join core.province pr on pr.id = p.province_id where p.is_active order by p.id limit 1'))[0];
  await sql('update core.province set is_active = false where id = ?', [project.province_id]);
  const editPath = `/admin/data/projects/${project.id}`;
  const edit = await admin.get(editPath);
  const provinceOption = edit.text.match(new RegExp(`<option value="${project.province_id}"([^>]*)>([^<]*)</option>`));
  t.check('a project in a deactivated province shows it as "(deactivated)", selected', provinceOption && /selected/.test(provinceOption[1]) && /\(deactivated\)/.test(provinceOption[2]), provinceOption ? provinceOption[2] : 'no option');
  const projectForm = (version, extra = {}) => ({ _csrf: field(edit.text, '_csrf'), _version: version, name: project.name, slug: '', project_type_id: String((edit.text.match(/<select id="d_project_type_id"[\s\S]*?<option value="(\d+)" selected/) || [])[1] || 1), pillar_id: String((edit.text.match(/<select id="d_pillar_id"[\s\S]*?<option value="(\d+)" selected/) || [])[1] || 1), province_id: String(project.province_id), description: 'Edited description.', village: '', latitude: '', longitude: '', start_date: '', ...extra });
  const keep = await post(editPath, projectForm(field(edit.text, '_version')));
  t.check('saving the project keeps the deactivated province', keep.status === 302 && (await sql('select province_id from core.project where id = ?', [project.id]))[0].province_id === project.province_id, String(keep.status));
  const fresh = await admin.get('/admin/data/projects/new');
  t.check('a NEW project is not offered the deactivated province', !new RegExp(`<option value="${project.province_id}"`).test(fresh.text));
  const choose = await post('/admin/data/projects', { ...projectForm(''), _csrf: field(fresh.text, '_csrf'), _once: field(fresh.text, '_once'), name: 'Picks a deactivated province' });
  t.check('...and choosing it anyway is refused', choose.status === 400 && /Choose province from the list/.test(choose.text), String(choose.status));
  await sql('update core.province set is_active = true where id = ?', [project.province_id]);

  // ---------------------------------------------------------------- stale form
  const e1 = await admin.get(editPath);
  const e2 = await admin.get(editPath);
  const base = (page) => projectForm(field(page.text, '_version'));
  const saved = await post(editPath, { ...base(e1), village: 'Saved first' });
  t.check('the first save is accepted', saved.status === 302 && (await sql('select village from core.project where id = ?', [project.id]))[0].village === 'Saved first');
  const old = await post(editPath, { ...base(e2), village: 'Saved from an old form' });
  t.check('a save over someone else\'s newer save is not written', old.status === 409 && old.text.includes('Someone else changed this while you were editing') && (await sql('select village from core.project where id = ?', [project.id]))[0].village === 'Saved first', String(old.status));
  t.check('...and the person sees both values', old.text.includes('Saved first') && old.text.includes('Saved from an old form'));
  const again = await post(editPath, { ...base(e2), _version: field(old.text, '_version'), village: 'Saved from an old form' });
  t.check('saving again with the new version works', again.status === 302 && (await sql('select village from core.project where id = ?', [project.id]))[0].village === 'Saved from an old form');

  // ---------------------------------------------------------------- bad input
  const newForm = async () => { const page = await admin.get('/admin/data/projects/new'); return { _csrf: field(page.text, '_csrf'), _once: field(page.text, '_once') }; };
  const create = async (extra) => post('/admin/data/projects', { ...projectForm(''), ...(await newForm()), ...extra });
  const dated = await create({ name: 'Impossible date project', start_date: '2026-02-31' });
  t.check('a project start date of 2026-02-31 is refused', dated.status === 400 && /real date/.test(dated.text), String(dated.status));
  const latOnly = await create({ name: 'Latitude only', latitude: '-9.4' });
  t.check('a latitude without a longitude is refused', latOnly.status === 400 && /both the latitude and the longitude/.test(latOnly.text), String(latOnly.status));
  const hexLat = await create({ name: 'Hex coordinates', latitude: '0x10', longitude: '1e3' });
  t.check('coordinates written as 0x10 or 1e3 are refused', hexLat.status === 400, String(hexLat.status));
  const longName = await create({ name: 'N'.repeat(151) });
  t.check('a name over its limit is refused, not cut', longName.status === 400 && /under 150 characters/.test(longName.text), String(longName.status));
  t.check('none of those were created', (await sql(`select count(*)::int n from core.project where name in ('Impossible date project', 'Latitude only', 'Hex coordinates') or length(name) > 150`))[0].n === 0);

  const odd = await create({ name: '日本語プロジェクト' });
  t.check('a project whose name has no Latin letters or digits is created', odd.status === 302, String(odd.status));
  const oddSlug = (await sql(`select slug from core.project where name = '日本語プロジェクト'`))[0];
  t.check('...with a fallback web address name', oddSlug && /^project-[a-z0-9]+$/.test(oddSlug.slug), oddSlug && oddSlug.slug);
  const dup = await create({ name: project.name });
  t.check('a duplicate name with a blank web address reports the error on the NAME field', dup.status === 400 && /id="d_name-error"/.test(dup.text) && !/id="d_slug-error"/.test(dup.text), String(dup.status));

  const once = await newForm();
  const twice = await Promise.all([post('/admin/data/projects', { ...projectForm(''), ...once, name: 'Added once only' }), post('/admin/data/projects', { ...projectForm(''), ...once, name: 'Added once only' })]);
  t.check('adding with one form token twice adds one record', (await sql(`select count(*)::int n from core.project where name = 'Added once only'`))[0].n === 1, twice.map((r) => r.status).join(','));

  // regions
  const regionPage = await admin.get('/admin/data/regions/new');
  const regionForm = (extra) => ({ _csrf: field(regionPage.text, '_csrf'), _once: '', country: 'Testland', state_province: 'North', ...extra });
  const firstRegion = await post('/admin/data/regions', { ...regionForm(), _once: field(regionPage.text, '_once') });
  const secondRegion = await post('/admin/data/regions', regionForm({ country: 'TESTLAND', state_province: 'north' }));
  t.check('a duplicate country and state (any capitals) is refused with a message', firstRegion.status === 302 && secondRegion.status === 400 && /already in the list/.test(secondRegion.text), `${firstRegion.status} ${secondRegion.status}`);
  const dupProvince = await post('/admin/data/provinces', { _csrf: await csrf('/admin/data/provinces/new'), name: (await sql('select name from core.province limit 1'))[0].name });
  t.check('a duplicate province name is a field message', dupProvince.status === 400 && /already uses that name/.test(dupProvince.text), String(dupProvince.status));
  const bio = await post(`/admin/data/board-members/${(await sql('select id from cms.board_member order by id limit 1'))[0].id}`, { _csrf: await csrf('/admin/data/board-members'), full_name: 'A', title: 'B', bio: 'x'.repeat(3001), sort_order: '1' });
  t.check('a biography over 3,000 characters is refused', bio.status === 400 && /under 3,000 characters/.test(bio.text), String(bio.status));

  // ---------------------------------------------------------------- files
  const docNew = await admin.get('/admin/data/documents/new');
  const docType = (docNew.text.match(/<select id="d_document_type_id"[\s\S]*?<option value="(\d+)"/) || [])[1];
  // (the first <option> is the empty "Choose" one, so take the first with a value)
  const typeId = (docNew.text.match(/<option value="(\d+)">/) || [])[1] || docType;
  const docForm = (extra = {}) => ({ _csrf: field(docNew.text, '_csrf'), _once: '', title: 'Annual report test', document_type_id: typeId, year: '2026', published_at: '2026-01-15', ...extra });
  const fake = await post('/admin/data/documents', { ...docForm(), _once: field(docNew.text, '_once') }, { file_key: { name: 'a.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\nthis is just text pretending to be a pdf') } });
  t.check('a file that only starts with %PDF is refused', fake.status === 400 && /real PDF/.test(fake.text), String(fake.status));
  const cut = makePdf('cut');
  const truncated = await post('/admin/data/documents', docForm({ _once: '' }), { file_key: { name: 'a.pdf', type: 'application/pdf', data: cut.subarray(0, cut.length - 40) } });
  t.check('a cut-off PDF is refused', truncated.status === 400, String(truncated.status));
  const withJs = await post('/admin/data/documents', docForm({ _once: '' }), { file_key: { name: 'a.pdf', type: 'application/pdf', data: Buffer.from(makePdf('js').toString('latin1').replace('/Type /Catalog', '/Type /Catalog /OpenAction << /S /JavaScript /JS (app.alert(1)) >>'), 'latin1') } });
  t.check('a PDF with JavaScript in it is refused', withJs.status === 400, String(withJs.status));
  t.check('nothing was created by those', (await sql(`select count(*)::int n from cms.document where title = 'Annual report test'`))[0].n === 0);

  const good = await post('/admin/data/documents', { ...docForm(), _once: field((await admin.get('/admin/data/documents/new')).text, '_once') }, { file_key: { name: 'r.pdf', type: 'application/pdf', data: makePdf('first') } });
  t.check('a real PDF is accepted', good.status === 302, String(good.status));
  const doc = (await sql(`select id, file_key from cms.document where title = 'Annual report test'`))[0];
  const storage = require('../../src/storage');
  t.check('...and its file is stored', Boolean(doc) && Boolean(await storage.get(doc.file_key)));
  const docEdit = await admin.get(`/admin/data/documents/${doc.id}`);
  const replaced = await post(`/admin/data/documents/${doc.id}`, { _csrf: field(docEdit.text, '_csrf'), _version: field(docEdit.text, '_version'), title: 'Annual report test', document_type_id: typeId, year: '2026', published_at: '2026-01-15' }, { file_key: { name: 'r2.pdf', type: 'application/pdf', data: makePdf('second') } });
  const doc2 = (await sql('select file_key from cms.document where id = ?', [doc.id]))[0];
  t.check('replacing the file stores the new one', replaced.status === 302 && doc2.file_key !== doc.file_key && Boolean(await storage.get(doc2.file_key)), String(replaced.status));
  t.check('...and deletes the old file', (await storage.get(doc.file_key)) === null);

  // a document dated in the future is not public yet
  await sql(`update cms.document set published_at = now() + interval '30 days' where id = ?`, [doc.id]);
  const visitor = client();
  t.check('a document dated in the future is not on the public Documents page', !(await visitor.get('/documents')).text.includes('Annual report test'));
  t.check('...and its file cannot be fetched by address', (await visitor.get(`/documents/${doc.id}/file`)).status === 404);
  await sql(`update cms.document set published_at = now() - interval '1 day' where id = ?`, [doc.id]);
  t.check('once the date has passed it is public', (await visitor.get('/documents')).text.includes('Annual report test'));

  // a failed save stores no photo
  const member = (await sql('select id, full_name, title from cms.board_member order by id limit 1'))[0];
  const photosBefore = (await sql('select count(*)::int n from core.photo'))[0].n;
  const memberPage = await admin.get(`/admin/data/board-members/${member.id}`);
  const failed = await post(`/admin/data/board-members/${member.id}`, { _csrf: field(memberPage.text, '_csrf'), _version: field(memberPage.text, '_version'), full_name: member.full_name, title: '', bio: '', sort_order: '1', photo_id_alt: 'A tiny test photo' }, { photo_id: { name: 'p.png', type: 'image/png', data: PNG } });
  t.check('a save that fails (empty title) is refused', failed.status === 400);
  t.check('...stores no photo', (await sql('select count(*)::int n from core.photo'))[0].n === photosBefore);
  t.check('...and says the file must be chosen again', /choose the file again/i.test(failed.text));

  // ---------------------------------------------------------------- emails filter
  const emails = await admin.get('/admin/data/emails?filters=open');
  t.check('the Emails log filter has the two new types', emails.text.includes('value="password_reset"') && emails.text.includes('value="password_changed"'));

  // ---------------------------------------------------------------- projects page
  const target = (await sql('select id, is_active from core.project where is_active order by id limit 1'))[0];
  const pToken = await csrf('/admin/projects');
  const weird = await admin.post(`/admin/projects/${target.id}/active`, { _csrf: pToken, active: '2' });
  t.check('/projects/:id/active with a value other than 0 or 1 is a 400', weird.status === 400, String(weird.status));
  const none = await admin.post(`/admin/projects/${target.id}/active`, { _csrf: pToken });
  t.check('...and with no value at all', none.status === 400 && (await sql('select is_active from core.project where id = ?', [target.id]))[0].is_active === true, String(none.status));
  const off = await admin.post(`/admin/projects/${target.id}/active`, { _csrf: pToken, active: '0' });
  t.check('0 deactivates', off.status === 302 && (await sql('select is_active from core.project where id = ?', [target.id]))[0].is_active === false);
  await admin.post(`/admin/projects/${target.id}/active`, { _csrf: pToken, active: '1' });

  await sql(`insert into core.project (name, slug, project_type_id, pillar_id, province_id, description, is_active) select 'Bulk ' || g, 'bulk-' || g, (select id from core.project_type where code = 'project'), (select id from core.pillar order by id limit 1), (select id from core.province order by id limit 1), repeat('A long **description**. ', 300), true from generate_series(1, 120) g`);
  const list = await admin.get('/admin/projects');
  const rows = (list.text.match(/data-open-dialog="project-/g) || []).length;
  t.check('Projects & Businesses shows at most 50 rows per page', rows > 0 && rows <= 50, `${rows} rows`);
  t.check('...with a Next link, and the list is small (no full Markdown bodies)', />Next</.test(list.text) && list.text.length < 400000, `${list.text.length} bytes`);
  const page3 = await admin.get('/admin/projects?page=3');
  t.check('page 3 works', page3.status === 200 && /page 3 of/.test(page3.text), String(page3.status));
  t.check('a huge page number is clamped, not a crash', (await admin.get('/admin/projects?page=99999999999')).status === 200);

  // ---------------------------------------------------------------- audit log
  await sql(`insert into core.audit_log (user_id, action, schema_name, table_name, record_id, summary) select null, 'update', 'core', 'project', g::text, 'Bulk row ' || g from generate_series(1, 130) g`);
  const first = await admin.get('/admin/audit');
  const countRows = (html) => (html.match(/<tr>\s*<td class="nowrap">/g) || []).length;
  t.check('the Audit Log shows at most 50 rows', countRows(first.text) === 50, `${countRows(first.text)}`);
  const huge = await admin.get('/admin/audit?page=1000');
  t.check('?page=1000 is one batch (not 1000 pages in one response)', huge.status === 200 && countRows(huge.text) <= 50 && huge.text.length < 400000, `${huge.text.length} bytes`);
  const next = first.text.match(/data-load-more="#audit-rows" href="([^"]*)"/);
  t.check('"Load more" is a cursor link (before=id)', next && /before=\d+/.test(unescape(next[1])), next ? next[1] : 'no link');
  const idsOf = (html) => [...html.matchAll(/Bulk row (\d+)/g)].map((m) => Number(m[1]));
  // New activity arrives while the person scrolls.
  await sql(`insert into core.audit_log (user_id, action, schema_name, table_name, record_id, summary) select null, 'update', 'core', 'project', g::text, 'Late row ' || g from generate_series(1, 20) g`);
  const second = await admin.get(unescape(next[1]), { headers: { 'x-requested-with': 'fetch' } });
  const firstIds = idsOf(first.text);
  const secondIds = idsOf(second.text);
  t.check('the next batch holds older rows only, with none repeated although 20 new rows arrived', secondIds.length > 0 && secondIds.every((id) => !firstIds.includes(id)) && Math.max(...secondIds) < Math.min(...firstIds), `${firstIds.length} then ${secondIds.length}`);
  t.check('...and the next batch is one batch too', countRows(second.text) <= 50);
});
