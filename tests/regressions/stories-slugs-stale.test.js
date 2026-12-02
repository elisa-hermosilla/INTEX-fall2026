// Stories in the admin site, and the two editors that notice a newer save.
//
// PUB-06 (admin side): when a story's web address name changes, the old one
//         is remembered (storyByOldSlug) so the public site can redirect; a
//         name made only of digits is never used, because /stories/123 also
//         means "story number 123".
// ERR-04  two drafts wanting the same web address name: publishing the
//         second gave a 500 (story_slug_uq).
// ENT-11  archived stories refuse unpublish and draft posts; pictures in
//         story text must come from this site.
// Phase 5 the story editor and the newsletter editor carry the record's
//         version: a save over someone else's newer save shows "Someone else
//         changed this while you were editing" with both versions.
// LOAD-09 the Stories list is paged at 50 and its rows carry no story text.

const t = require('./lib')(__filename);

t.run(async (tools) => {
  const { sql } = tools;
  const h = require('./entries-helpers')(tools);
  const storiesService = require('../../src/services/stories');
  const worker = await h.phone('field.demo@example.org');
  const admin = await h.staff('admin.demo@example.org');
  const editor = await h.staff('editor.demo@example.org');

  let n = 0;
  async function newStory(title, slug = '') {
    n += 1;
    const entry = await worker.entry({ type: 'story', people: [{ name: `Person ${n}`, consent: true }], note: `Raw story ${n} from the field.` });
    await h.approve(admin, entry.id);
    const res = await h.submitForm(admin, `/admin/stories/new?entry=${entry.id}`, `/admin/stories?entry=${entry.id}`, { f_title: title, f_slug: slug, f_body: `Body of ${title}.` });
    const id = Number(String(res.location).split('/').pop());
    return { id, page: `/admin/stories/${id}`, status: res.status, entry };
  }
  const story = async (id) => (await sql('select * from cms.story where id = ?', [id]))[0];
  const post = async (who, s, action, fields) => who.post(`${s.page}/${action}`, { ...(await h.formFields(who, s.page, `${s.page}/draft`)), ...fields });
  const fields = (title, extra = {}) => ({ f_title: title, f_slug: '', f_body: `Body of ${title}.`, ...extra });

  // ------------------------------------------------------------ slugs
  const one = await newStory('Water for Visale');
  await post(admin, one, 'publish', fields('Water for Visale'));
  t.check('a story is published at a web address name made from its title', (await story(one.id)).slug === 'water-for-visale' && (await story(one.id)).published_at !== null, (await story(one.id)).slug);
  t.check('an address that never existed has no old story', (await storiesService.storyByOldSlug('never-used')) === null);

  await post(admin, one, 'publish', fields('Water for Visale', { f_slug: 'clean-water-visale' }));
  t.check('the web address name is changed', (await story(one.id)).slug === 'clean-water-visale');
  const old = await storiesService.storyByOldSlug('water-for-visale');
  t.check('storyByOldSlug(old name) gives the current address', old && old.slug === 'clean-water-visale', JSON.stringify(old));
  t.check('storyByOldSlug(current name) is null: it is not an OLD address', (await storiesService.storyByOldSlug('clean-water-visale')) === null);
  await post(admin, one, 'publish', fields('Water for Visale', { f_slug: 'tanks-in-visale' }));
  const [first, second] = [await storiesService.storyByOldSlug('water-for-visale'), await storiesService.storyByOldSlug('clean-water-visale')];
  t.check('after a second change both old names lead to the newest address', first && second && first.slug === 'tanks-in-visale' && second.slug === 'tanks-in-visale', JSON.stringify([first, second]));
  for (const bad of ['', 'x'.repeat(500), null, 42, ['a']]) {
    let result = 'threw';
    try { result = await storiesService.storyByOldSlug(bad); } catch (err) { result = `threw ${err.message}`; }
    t.check(`storyByOldSlug(${JSON.stringify(bad).slice(0, 20)}) is null, not an error`, result === null, String(result));
  }

  // Another story cannot take a name that is someone's old address (old links would open the wrong story).
  const two = await newStory('Another story', 'water-for-visale');
  t.check('a new story asking for another story\'s old name gets a different one', (await story(two.id)).slug !== 'water-for-visale' && (await story(two.id)).slug.startsWith('water-for-visale'), (await story(two.id)).slug);
  // Going back to its own old name is fine, and that name stops being "old".
  await post(admin, one, 'publish', fields('Water for Visale', { f_slug: 'clean-water-visale' }));
  t.check('a story may take back its own old name', (await story(one.id)).slug === 'clean-water-visale' && (await storiesService.storyByOldSlug('clean-water-visale')) === null && (await storiesService.storyByOldSlug('tanks-in-visale')).slug === 'clean-water-visale');

  // A numeric name would shadow a story id.
  const numeric = await newStory('2026', '12345');
  const numericSlug = (await story(numeric.id)).slug;
  t.check('a web address name of only digits is never used', !/^[0-9]+$/.test(numericSlug) && numericSlug.includes('12345'), numericSlug);
  await post(admin, numeric, 'draft', fields('2026', { f_slug: String(one.id) }));
  const draftSlug = (await sql(`select data->>'slug' as slug from cms.content_version where content_type = 'story' and record_id = ? and status = 'draft'`, [numeric.id]))[0].slug;
  t.check('...also when typed in the editor as another story\'s id', !/^[0-9]+$/.test(draftSlug), draftSlug);

  // ERR-04: two drafts that want the same name. Older data can hold such a pair; publishing the second must not crash.
  const left = await newStory('Left story');
  const right = await newStory('Right story');
  for (const s of [left, right]) {
    await sql(`update cms.content_version set data = jsonb_set(data, '{slug}', '"shared-name"') where content_type = 'story' and record_id = ? and status = 'draft'`, [s.id]);
  }
  const firstOut = await h.submitForm(admin, '/admin/stories?tab=unapproved', `/admin/stories/${left.id}/publish-now`, {});
  const secondOut = await h.submitForm(admin, '/admin/stories?tab=unapproved', `/admin/stories/${right.id}/publish-now`, {});
  t.check('the first of two drafts with the same name publishes', firstOut.status < 400 && (await story(left.id)).slug === 'shared-name' && (await story(left.id)).published_at !== null, String(firstOut.status));
  t.check('the second is refused with a message, not a crash', secondOut.status < 400 && (await story(right.id)).published_at === null && (await h.landing(admin, secondOut)).includes('already used by'), String(secondOut.status));
  const viaEditor = await post(admin, right, 'publish', { f_title: 'Right story', f_slug: 'shared-name', f_body: 'Body of Right story.' });
  t.check('publishing it from the editor with the taken name gives it the next free name', viaEditor.status < 500 && (await story(right.id)).slug !== 'shared-name', `${viaEditor.status} ${(await story(right.id)).slug}`);

  // ------------------------------------------------------------ ENT-11: archived stories, pictures
  const arch = await newStory('To be archived');
  await post(admin, arch, 'publish', fields('To be archived'));
  await h.submitForm(admin, arch.page, `${arch.page}/archive`, {});
  const archived = await story(arch.id);
  t.check('the story is archived (still marked as published before)', archived.archived_at !== null && archived.published_at !== null);
  const token = await admin.token('/admin/stories');
  const unpublish = await admin.post(`${arch.page}/unpublish`, { _csrf: token });
  t.check('an archived story refuses "unpublish"', (await story(arch.id)).published_at !== null && (await h.landing(admin, unpublish)).includes('This story is archived'), String(unpublish.status));
  const draft = await admin.post(`${arch.page}/draft`, { _csrf: token, f_title: 'Changed while archived', f_slug: '', f_body: 'x' });
  const drafts = (await sql(`select count(*)::int n from cms.content_version where content_type = 'story' and record_id = ? and status = 'draft'`, [arch.id]))[0].n;
  t.check('an archived story refuses a draft post', drafts === 0 && draft.status < 400 && (await h.landing(admin, draft)).includes('This story is archived'), `${draft.status}, ${drafts} drafts`);
  const publishArchived = await admin.post(`${arch.page}/publish-now`, { _csrf: token });
  t.check('...and one-click publish', publishArchived.status < 400 && (await story(arch.id)).archived_at !== null);

  const outside = await post(admin, one, 'draft', { f_title: 'Water for Visale', f_slug: '', f_body: 'Look ![a tank](https://example.com/tank.jpg) here.' });
  t.check('a picture from another site in the story text is refused', outside.status === 400 && outside.text.includes('must come from this site') && outside.text.includes('https://example.com/tank.jpg'), String(outside.status));
  const inside = await post(admin, one, 'draft', { f_title: 'Water for Visale', f_slug: '', f_body: 'Look ![a tank](/media/00000000-0000-4000-8000-000000000000/800) here.' });
  t.check('a picture from this site is accepted', inside.status >= 300 && inside.status < 400, String(inside.status));

  // ERR-02: ids in the address.
  for (const bad of ['99999999999', '0x1', '1e0', '1.0']) {
    const res = await admin.post(`/admin/stories/${bad}/unpublish`, { _csrf: token });
    t.check(`/admin/stories/${bad}/unpublish is not found`, res.status === 404, String(res.status));
  }
  t.check('story 1 was not unpublished by any of those', (await story(1)).published_at !== null);

  // ------------------------------------------------------------ stale forms
  const shared = await newStory('Shared story');
  // Both open the editor; the editor saves first; then the admin saves.
  const adminForm = await h.formFields(admin, shared.page, `${shared.page}/draft`);
  const saved = await post(editor, shared, 'draft', { f_title: 'Title by the editor', f_slug: '', f_body: 'Text by the editor.' });
  t.check('the editor saves a draft', saved.status >= 300 && saved.status < 400, String(saved.status));
  const clash = await admin.post(`${shared.page}/draft`, { ...adminForm, f_title: 'Title by the admin', f_slug: '', f_body: 'Text by the admin.' });
  const kept = (await sql(`select data->>'title' as title from cms.content_version where content_type = 'story' and record_id = ? and status = 'draft'`, [shared.id]))[0].title;
  t.check('story editor: a save over a newer save is refused, with both versions shown', clash.status === 409 && clash.text.includes('Someone else changed this while you were editing') && clash.text.includes('Title by the editor') && clash.text.includes('Title by the admin') && kept === 'Title by the editor', `${clash.status}, draft title "${kept}"`);
  // The page that came back carries the new version: saving it again (after looking) goes through.
  const newVersion = (clash.text.match(/name="_version" value="([^"]*)"/) || [])[1];
  const again = await admin.post(`${shared.page}/draft`, { ...adminForm, _version: newVersion, f_title: 'Title by the admin', f_slug: '', f_body: 'Text by the admin.' });
  t.check('...and saving again from that page works', again.status >= 300 && again.status < 400 && (await sql(`select data->>'title' as title from cms.content_version where content_type = 'story' and record_id = ? and status = 'draft'`, [shared.id]))[0].title === 'Title by the admin', String(again.status));

  const made = await admin.submit('/admin/updates', { title: 'Shared newsletter', start: '2026-01-01', end: '2026-06-30' }, '/admin/updates/new');
  const page = made.location;
  const mine = await h.formFields(admin, page, page);
  await editor.post(page, { ...(await h.formFields(editor, page, page)), title: 'Shared newsletter', body: 'Text by the editor.' });
  const clash2 = await admin.post(page, { ...mine, title: 'Shared newsletter', body: 'Text by the admin.' });
  const body = (await sql('select body from cms.donor_update where id = ?', [Number(String(page).split('/').pop())]))[0].body;
  t.check('newsletter editor: a save over a newer save is refused, with both versions shown', clash2.status === 409 && clash2.text.includes('Someone else changed this while you were editing') && clash2.text.includes('Text by the editor.') && clash2.text.includes('Text by the admin.') && body === 'Text by the editor.', `${clash2.status}, saved "${body}"`);

  // ------------------------------------------------------------ LOAD-09: the Stories list
  const source = (await story(one.id)).source_entry_id;
  const creator = (await story(one.id)).created_by;
  await sql(`insert into cms.story (title, slug, body, source_entry_id, created_by)
             select 'Paging story ' || g, 'paging-story-' || g, repeat('UNIQUE-BODY-MARKER ', 200), ?, ? from generate_series(1, 70) g`, [source, creator]);
  const list = (await admin.get('/admin/stories?tab=unapproved')).text;
  const rows = (list.match(/<a href="\/admin\/stories\/\d+">/g) || []).length;
  t.check('the Stories list shows 50 a page and links to the next', rows === 50 && list.includes('page=2'), `${rows} rows`);
  t.check('list rows carry no story text', !list.includes('UNIQUE-BODY-MARKER') && list.length < 400000, `${list.length} bytes`);
  const page2 = (await admin.get('/admin/stories?tab=unapproved&page=2')).text;
  t.check('page 2 shows the rest', (page2.match(/<a href="\/admin\/stories\/\d+">/g) || []).length > 0);
});
