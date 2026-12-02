// Site Management drafts and publishing (Area E).
//
//   SITE-03  publishing a draft applies only the fields the draft changed; a
//            field corrected elsewhere (Manage Data) since the draft began is kept.
//   SITE-04  one draft per page, but a confirm step lists every section with
//            unpublished changes, who changed it and when; the banner too.
//   SITE-06  contact email and phone are checked; the footer shows a published
//            change at once.
//   Stale    a save over someone else's newer save of the same section is not
//            written, and the person sees the differences. Two people saving
//            different sections of a never-edited page at the same moment both
//            succeed (no unique-constraint 500).

const t = require('./lib')(__filename);

const unescape = (s) => String(s).replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  const editor = client();
  await signIn(admin, 'admin.demo@example.org');
  await signIn(editor, 'editor.demo@example.org');
  const editorFirst = (await sql(`select first_name from core.staff_user where email = 'editor.demo@example.org'`))[0].first_name;

  const pageOf = async (slug) => (await sql('select id from cms.page where slug = ?', [slug]))[0].id;
  const field = (html, name) => {
    const m = html.match(new RegExp(`name="${name}" value="([^"]*)"`));
    return m ? unescape(m[1]) : '';
  };
  // Opens a section form and returns its token and the hidden fields.
  async function open(c, path) {
    const res = await c.get(path);
    return { status: res.status, text: res.text, csrf: field(res.text, '_csrf'), version: field(res.text, '_version') };
  }
  const save = (c, path, form, from) => c.post(`${path}/draft`, form);

  // ---------------------------------------------------------------- race on a never-edited page
  const aboutId = await pageOf('about');
  t.check('About has never been edited', (await sql(`select count(*)::int n from cms.content_version where content_type = 'page' and record_id = ?`, [aboutId]))[0].n === 0);
  const introPath = `/admin/site/page/${aboutId}/intro`;
  const legalPath = `/admin/site/page/${aboutId}/legal`;
  const [aForm, eForm] = [await open(admin, introPath), await open(editor, legalPath)];
  const [r1, r2] = await Promise.all([
    admin.post(`${introPath}/draft`, { _csrf: aForm.csrf, _version: aForm.version, f_intro: 'Intro typed by the admin at the same moment.' }),
    editor.post(`${legalPath}/draft`, { _csrf: eForm.csrf, _version: eForm.version, f_legal_status: 'Legal text typed by the editor at the same moment.' }),
  ]);
  t.check('two people saving different sections of a never-edited page both succeed (no 500)', r1.status === 302 && r2.status === 302, `${r1.status} and ${r2.status}`);
  const draft = (await sql(`select data, field_log from cms.content_version where content_type = 'page' and record_id = ? and status = 'draft'`, [aboutId]))[0];
  t.check('...and the one draft holds both changes', draft && draft.data.intro.startsWith('Intro typed by the admin') && draft.data.legal_status.startsWith('Legal text typed by the editor'));
  t.check('...with who changed each field', draft && draft.field_log.intro && draft.field_log.legal_status && draft.field_log.intro.by !== draft.field_log.legal_status.by);
  t.check('nothing is live yet', !(await sql(`select text_value from cms.page_block where page_id = ? and block_key = 'intro'`, [aboutId]))[0].text_value.startsWith('Intro typed'));

  // ---------------------------------------------------------------- stale form
  const a1 = await open(admin, introPath);
  const e1 = await open(editor, introPath);
  const first = await admin.post(`${introPath}/draft`, { _csrf: a1.csrf, _version: a1.version, f_intro: 'Intro, second version by the admin.' });
  t.check('the first save of a section is accepted', first.status === 302);
  const stale = await editor.post(`${introPath}/draft`, { _csrf: e1.csrf, _version: e1.version, f_intro: 'Intro by the editor from an old form.' });
  t.check('a save over someone else\'s newer save of the same section is refused', stale.status === 409 && stale.text.includes('Someone else changed this while you were editing'), String(stale.status));
  t.check('...it shows their values beside the person\'s own', stale.text.includes('Intro, second version by the admin.') && stale.text.includes('Intro by the editor from an old form.'));
  t.check('...and nothing was written', (await sql(`select data from cms.content_version where content_type = 'page' and record_id = ? and status = 'draft'`, [aboutId]))[0].data.intro === 'Intro, second version by the admin.');
  const retry = await editor.post(`${introPath}/draft`, { _csrf: e1.csrf, _version: field(stale.text, '_version'), f_intro: 'Intro by the editor from an old form.' });
  t.check('saving again after looking (with the new version) works', retry.status === 302 && (await sql(`select data from cms.content_version where content_type = 'page' and record_id = ? and status = 'draft'`, [aboutId]))[0].data.intro === 'Intro by the editor from an old form.');

  // ---------------------------------------------------------------- SITE-04: confirm step and banner
  const historyPath = `/admin/site/page/${aboutId}/our-history`;
  const h1 = await open(editor, historyPath);
  await editor.post(`${historyPath}/draft`, { _csrf: h1.csrf, _version: h1.version, f_history: 'Unfinished history written by the editor.', history_photo_current: '', history_photo_alt: '' });
  const liveBefore = (await sql(`select text_value from cms.page_block where page_id = ? and block_key = 'history'`, [aboutId]))[0].text_value;
  t.check('the editor\'s history draft is saved', (await sql(`select data from cms.content_version where content_type = 'page' and record_id = ? and status = 'draft'`, [aboutId]))[0].data.history.startsWith('Unfinished history'));

  const banner = await admin.get(introPath);
  t.check('the draft banner names the sections with changes and who edited them', banner.text.includes('has a draft that is not published yet') && banner.text.includes(`Our history (edited by ${editorFirst}`) && banner.text.includes('Page introduction (edited by'), banner.text.match(/draft-sections[\s\S]{0,400}/) ? '' : 'no list');

  // The admin publishes the Page introduction.
  const i2 = await open(admin, introPath);
  const publish = await admin.post(`${introPath}/publish`, { _csrf: i2.csrf, _version: i2.version, f_intro: 'Introduction approved by the admin.' });
  t.check('Publish goes to the confirm step, not straight to the public site', publish.status === 302 && publish.location.includes(`/admin/site/page/${aboutId}/publish`), `${publish.status} ${publish.location}`);
  t.check('...nothing is live yet', (await sql(`select text_value from cms.page_block where page_id = ? and block_key = 'history'`, [aboutId]))[0].text_value === liveBefore && !(await sql(`select text_value from cms.page_block where page_id = ? and block_key = 'intro'`, [aboutId]))[0].text_value.startsWith('Introduction approved'));
  const confirm = await admin.get(publish.location);
  const confirmText = unescape(confirm.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  t.check('the confirm step says "Publishing will also publish: Our history (edited by <the editor>, <date>)"', /Publishing will also publish:\s*Our history \(edited by [^,)]*, [A-Z][a-z]{2} \d{1,2}\)/.test(confirmText) && confirmText.includes(`edited by ${editorFirst}`), confirmText.match(/Publishing will also publish:[^.]{0,120}/) ? confirmText.match(/Publishing will also publish:[^.]{0,120}/)[0] : confirmText.slice(0, 200));
  t.check('...and lists the section being published (Page introduction)', /You are publishing\s*Page introduction \(edited by/.test(confirmText));

  const noConfirm = await admin.post(`/admin/site/page/${aboutId}/publish-draft`, { _csrf: i2.csrf });
  t.check('the publish address does nothing without the confirmation', noConfirm.status === 302 && noConfirm.location.includes('/publish') && (await sql(`select text_value from cms.page_block where page_id = ? and block_key = 'history'`, [aboutId]))[0].text_value === liveBefore);
  const done = await admin.post(`/admin/site/page/${aboutId}/publish-draft`, { _csrf: i2.csrf, confirm: '1', _version: field(confirm.text, '_version'), back: introPath });
  t.check('after the confirmation, everything listed goes live', done.status === 302 && (await sql(`select text_value from cms.page_block where page_id = ? and block_key = 'history'`, [aboutId]))[0].text_value.startsWith('Unfinished history') && (await sql(`select text_value from cms.page_block where page_id = ? and block_key = 'intro'`, [aboutId]))[0].text_value.startsWith('Introduction approved'));

  // ---------------------------------------------------------------- SITE-03: board member
  const member = (await sql('select id, title, bio from cms.board_member where is_active order by id limit 1'))[0];
  const memberPath = `/admin/site/board/${member.id}/profile`;
  const photo = (await sql('select b.photo_id, p.alt_text from cms.board_member b left join core.photo p on p.id = b.photo_id where b.id = ?', [member.id]))[0];
  const m1 = await open(admin, memberPath);
  await admin.post(`${memberPath}/draft`, {
    _csrf: m1.csrf, _version: m1.version, f_full_name: (await sql('select full_name from cms.board_member where id = ?', [member.id]))[0].full_name, f_title: member.title, f_bio: 'A new biography saved as a draft.',
    photo_current: photo.photo_id || '', photo_alt: photo.alt_text || '',
  });
  t.check('the biography draft is saved', (await sql(`select data from cms.content_version where content_type = 'board_member' and record_id = ? and status = 'draft'`, [member.id])).length === 1);
  // Someone corrects the title in Manage Data (live).
  const d1 = await open(admin, `/admin/data/board-members/${member.id}`);
  const correct = await admin.post(`/admin/data/board-members/${member.id}`, { _csrf: d1.csrf, _version: d1.version, full_name: (await sql('select full_name from cms.board_member where id = ?', [member.id]))[0].full_name, title: 'Title corrected in Manage Data', bio: member.bio || '', sort_order: '1' });
  t.check('the title is corrected in Manage Data', correct.status === 302 && (await sql('select title from cms.board_member where id = ?', [member.id]))[0].title === 'Title corrected in Manage Data', String(correct.status));
  const pub = await admin.post(`/admin/site/board/${member.id}/publish-draft`, { _csrf: d1.csrf, confirm: '1' });
  const after = (await sql('select title, bio from cms.board_member where id = ?', [member.id]))[0];
  t.check('publishing the old draft keeps the corrected title', after.title === 'Title corrected in Manage Data', after.title);
  t.check('...and applies the biography the draft changed', after.bio === 'A new biography saved as a draft.', String(after.bio).slice(0, 50));

  // ---------------------------------------------------------------- odd forms (ERR-04)
  const homeId = await pageOf('home');
  const heroPath = `/admin/site/page/${homeId}/hero`;
  const hero = await open(admin, heroPath);
  const boundary = '----s3';
  const multi = (fields) => Object.entries(fields).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('') + `--${boundary}--\r\n`;
  const odd = await admin.send('POST', `${heroPath}/draft`, { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body: multi({ _csrf: hero.csrf, _version: hero.version, 'f_tagline[a]': 'x', f_hero_headline: 'Headline' }) });
  t.check('a multipart field named f_tagline[a] is a message on the form, not a 500', odd.status === 400 && odd.text.includes('as plain text'), String(odd.status));
  t.check('a kind named __proto__ or constructor is a 404', (await admin.get('/admin/site/__proto__/1/hero')).status === 404 && (await admin.get('/admin/site/constructor/1/hero')).status === 404);
  t.check('a huge record id is a 404', (await admin.get('/admin/site/page/99999999999/hero')).status === 404);
  const tooLong = await admin.post(`${heroPath}/draft`, { _csrf: hero.csrf, _version: hero.version, f_hero_headline: 'H'.repeat(201) });
  t.check('a headline over its limit is refused with the limit named', tooLong.status === 400 && /under 200 characters/.test(tooLong.text), String(tooLong.status));

  // ---------------------------------------------------------------- SITE-06: contact details
  const contactId = await pageOf('contact');
  const officePath = `/admin/site/page/${contactId}/office`;
  const o1 = await open(admin, officePath);
  const office = (email, phone) => ({ _csrf: o1.csrf, _version: o1.version, f_contact_name: 'SR&C Office', f_contact_role: 'Line under the name', f_contact_email: email, f_contact_phone_1: phone, f_contact_phone_2: '', f_contact_address: 'PO Box 739, Honiara' });
  const badEmail = await admin.post(`${officePath}/draft`, office('office at srca dot org', '+677 715 0132'));
  t.check('an email written in words is refused', badEmail.status === 400 && badEmail.text.includes('address that can receive mail'), String(badEmail.status));
  const badPhone = await admin.post(`${officePath}/draft`, office('office@srca.example', 'ask at the office'));
  t.check('a phone written in words is refused', badPhone.status === 400 && badPhone.text.includes('as a phone number'), String(badPhone.status));
  t.check('...and nothing was saved', (await sql(`select count(*)::int n from cms.content_version where content_type = 'page' and record_id = ? and status = 'draft'`, [contactId]))[0].n === 0);
  const goodSave = await admin.post(`${officePath}/draft`, office('new.office@srca.example', '+677 700 1234'));
  t.check('valid details are saved', goodSave.status === 302);
  const footerBefore = (await client().get('/')).text;
  const pub2 = await admin.post(`/admin/site/page/${contactId}/publish-draft`, { _csrf: o1.csrf, confirm: '1' });
  const footerAfter = (await client().get('/')).text;
  t.check('after publishing, the footer shows the new email at once (cache cleared)', !footerBefore.includes('new.office@srca.example') && footerAfter.includes('new.office@srca.example'), String(pub2.status));
});
