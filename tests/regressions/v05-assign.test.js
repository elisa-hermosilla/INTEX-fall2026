// v0.5: assigning inquiries from the Inquiries list.
//
//   - Assign (one inquiry) goes through the Change Owner route: owner, email, audit
//     log and the AI "final owner" are recorded the same way.
//   - Assign All (many): one POST, one transaction. Needs can_edit_crm (a viewer gets
//     403 and nothing changes); a row assigned in the meantime is skipped and named;
//     each new owner gets ONE email listing everything; one audit entry per assigned
//     contact; the AI accuracy record is filled; a double submit assigns once.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  const viewer = client();
  await signIn(admin, 'admin.demo@example.org');
  await signIn(viewer, 'viewer.demo@example.org');

  const editorId = (await sql(`select id from core.staff_user where email = 'editor.demo@example.org'`))[0].id;
  const adminId = (await sql(`select id from core.staff_user where email = 'admin.demo@example.org'`))[0].id;
  const statusNew = (await sql(`select id from crm.contact_status where code = 'new'`))[0].id;
  const typeId = (await sql(`select id from crm.inquiry_type order by id limit 1`))[0].id;

  // A contact with an open inquiry and no owner. `extra` adds a second inquiry for the same contact.
  async function make(last, { extra = false, archived = false } = {}) {
    const [{ id: contactId }] = await sql(
      `insert into crm.contact (first_name, last_name, email, contact_status_id, archived_at) values (?, ?, ?, ?, ${archived ? 'now()' : 'null'}) returning id`,
      ['Assign', last, `assign.${last.toLowerCase()}@example.org`, statusNew]
    );
    const add = async (minutesAgo) => (await sql(`insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at, submitted_at) values (?, ?, 'Hello from ' || ?, '/contact', now(), now() - (? || ' minutes')::interval) returning id`, [contactId, typeId, last, String(minutesAgo)]))[0].id;
    const inquiryId = await add(60);
    const secondId = extra ? await add(30) : null;
    return { contactId, inquiryId, secondId };
  }
  const ownerOf = async (contactId) => (await sql(`select owner_user_id from crm.contact where id = ?`, [contactId]))[0].owner_user_id;
  const field = (html, name) => { const m = html.match(new RegExp(`name="${name}" value="([^"]*)"`)); return m ? m[1] : ''; };
  const mails = async (to, sinceId) => sql(`select id, subject, body from crm.email_message where email_type = 'owner_notification' and to_email = ? and id > ? order by id`, [to, sinceId]);
  const lastMail = async () => (await sql(`select coalesce(max(id), 0)::int as n from crm.email_message`))[0].n;

  const A = await make('Alpha', { extra: true }); // two inquiries, one contact
  const B = await make('Bravo');
  const C = await make('Charlie');
  const D = await make('Delta');
  const E = await make('Echo', { archived: true });

  // The AI suggested the admin for Bravo's inquiry; staff will choose the editor (an override).
  await sql(`insert into crm.ai_triage (inquiry_id, suggested_owner_user_id, decision) values (?, ?, 'pending')`, [B.inquiryId, adminId]);

  const listPath = '/admin/inquiries?tab=unassigned';
  const pagePath = '/admin/inquiries/assign-all?tab=unassigned';

  // ------------------------------------------------------------------ permission
  const viewerPage = await viewer.get(pagePath);
  t.check('a user without can_edit_crm cannot open Assign All (403)', viewerPage.status === 403, String(viewerPage.status));
  const viewerList = (await viewer.get(listPath)).text;
  t.check('...and the list shows them no Assign buttons', !viewerList.includes('Assign All') && !/>Assign<span/.test(viewerList));
  const viewerPost = await viewer.submit('/admin/inquiries/assign-all', { [`row_${A.inquiryId}`]: String(editorId) }, listPath);
  t.check('...and cannot post Assign All (403)', viewerPost.status === 403, String(viewerPost.status));
  const viewerSingle = await viewer.submit(`/admin/contacts/${A.contactId}/owner`, { owner: String(editorId), form: 'assign', inquiry_id: String(A.inquiryId) }, listPath);
  t.check('...and cannot use the single Assign form (403)', viewerSingle.status === 403, String(viewerSingle.status));
  t.check('...and nothing changed', (await ownerOf(A.contactId)) === null);

  // ------------------------------------------------------------------ the list and the pop-up pages
  const list = (await admin.get(listPath)).text;
  t.check('the Unassigned tab shows Assign All', list.includes('Assign All'));
  t.check('every row has Open, and unassigned rows have Assign to the left of it', new RegExp(`/admin/inquiries/${B.inquiryId}/assign[^>]*>Assign[\\s\\S]{0,400}?/admin/inquiries/${B.inquiryId}"[^>]*>Open`).test(list));
  t.check('an archived contact has no Assign button', !list.includes(`/admin/inquiries/${E.inquiryId}/assign`));
  t.check('the All tab shows Assign only on unassigned rows and no Assign All', !(await admin.get('/admin/inquiries?tab=all')).text.includes('Assign All'));

  const one = await admin.get(`/admin/inquiries/${B.inquiryId}/assign?back=${encodeURIComponent(listPath)}`);
  t.check('the Assign page previews the inquiry (name, organization, type, message)', one.status === 200 && one.text.includes('Assign Bravo') && one.text.includes('Individual') && one.text.includes('Hello from Bravo'));
  t.check('...and preselects the AI suggested owner', new RegExp(`<option value="${adminId}" selected>`).test(one.text));

  const all = await admin.get(pagePath);
  t.check('the Assign All page has one row per contact (two inquiries of Alpha are one row)', all.status === 200 && all.text.includes(`name="row_${A.inquiryId}"`) && !all.text.includes(`name="row_${A.secondId}"`) && all.text.includes('+ 1 more unassigned inquiry'));
  t.check('...with a "Set all to" select and Leave unassigned', all.text.includes('data-set-all') && all.text.includes('Leave unassigned'));
  t.check('...and the AI suggestion preselected for Bravo', new RegExp(`name="row_${B.inquiryId}"[\\s\\S]*?<option value="${adminId}" selected>`).test(all.text));
  t.check('...and no archived contact', !all.text.includes(`name="row_${E.inquiryId}"`));

  // ------------------------------------------------------------------ Assign All
  const csrf = field(all.text, '_csrf');
  const once = field(all.text, '_once');
  // Somebody else assigns Charlie after the page was drawn.
  await sql(`update crm.contact set owner_user_id = ? where id = ?`, [adminId, C.contactId]);
  const before = await lastMail();
  const auditBefore = (await sql(`select count(*)::int n from core.audit_log where summary like 'Assigned Assign % (Assign All)'`))[0].n;
  const post = await admin.post('/admin/inquiries/assign-all', {
    _csrf: csrf,
    _once: once,
    back: listPath,
    [`row_${A.inquiryId}`]: String(editorId), // two inquiries -> editor
    [`row_${B.inquiryId}`]: String(editorId), // an override of the AI suggestion (admin)
    [`row_${C.inquiryId}`]: String(editorId), // already assigned meanwhile: skipped
    [`row_${D.inquiryId}`]: '', // left unassigned
    [`row_${E.inquiryId}`]: String(editorId), // archived: never assignable, skipped
  });
  t.check('Assign All answers with a redirect to the Unassigned tab', post.status === 302 && post.location === listPath, `${post.status} ${post.location}`);
  t.check('Alpha and Bravo now belong to the editor', (await ownerOf(A.contactId)) === editorId && (await ownerOf(B.contactId)) === editorId);
  t.check('Charlie keeps the owner somebody else gave (skipped)', (await ownerOf(C.contactId)) === adminId);
  t.check('Delta stays unassigned and the archived contact is never assigned', (await ownerOf(D.contactId)) === null && (await ownerOf(E.contactId)) === null);

  const message = (await admin.get(listPath)).text;
  t.check('the message counts inquiries (3: Alpha has two), the one left, and names the skipped ones', message.includes('3 inquiries assigned.') && message.includes('1 left unassigned.') && message.includes('Assign Charlie') && message.includes('Assign Echo'));

  const editorMails = await mails('editor.demo@example.org', before);
  t.check('the editor got exactly ONE email for all three inquiries', editorMails.length === 1 && editorMails[0].subject.includes('3 inquiries were assigned to you'), JSON.stringify(editorMails.map((m) => m.subject)));
  t.check('...and it lists every inquiry (Alpha twice, Bravo)', editorMails[0] && (editorMails[0].body.match(/Assign Alpha/g) || []).length === 2 && editorMails[0].body.includes('Assign Bravo') && editorMails[0].body.includes(`/admin/inquiries/${A.secondId}`));
  t.check('nobody else was emailed', (await mails('admin.demo@example.org', before)).length === 0);

  const audits = await sql(`select record_id, summary from core.audit_log where summary like 'Assigned Assign % (Assign All)' order by id`);
  t.check('one audit entry per assigned contact (two), none for skipped or left ones', audits.length - auditBefore === 2 && audits.some((r) => r.record_id === String(A.contactId)) && audits.some((r) => r.record_id === String(B.contactId)), String(audits.length));

  const triage = (await sql(`select decision, final_owner_user_id from crm.ai_triage where inquiry_id = ?`, [B.inquiryId]))[0];
  t.check('the final owner is recorded for the AI accuracy tracking (changed from the suggestion)', triage.final_owner_user_id === editorId && triage.decision === 'changed', JSON.stringify(triage));

  // ------------------------------------------------------------------ double submit
  const F = await make('Foxtrot');
  const G = await make('Golf');
  const page2 = (await admin.get(pagePath)).text;
  const formTwo = { _csrf: field(page2, '_csrf'), _once: field(page2, '_once'), back: listPath, [`row_${F.inquiryId}`]: String(adminId), [`row_${G.inquiryId}`]: String(adminId) };
  const before2 = await lastMail();
  const auditBefore2 = (await sql(`select count(*)::int n from core.audit_log where summary like 'Assigned Assign % (Assign All)'`))[0].n;
  const twice = await Promise.all([1, 2, 3].map(() => admin.post('/admin/inquiries/assign-all', formTwo)));
  t.check('three identical Assign All posts: all redirect (no error)', twice.every((r) => r.status === 302), twice.map((r) => r.status).join(','));
  t.check('...and the two contacts were assigned once', (await ownerOf(F.contactId)) === adminId && (await ownerOf(G.contactId)) === adminId);
  t.check('...with one email to the admin', (await mails('admin.demo@example.org', before2)).length === 1);
  t.check('...and two audit entries, not six', (await sql(`select count(*)::int n from core.audit_log where summary like 'Assigned Assign % (Assign All)'`))[0].n - auditBefore2 === 2);

  // ------------------------------------------------------------------ refused input
  const H = await make('Hotel');
  const outsider = (await sql(`select id from core.staff_user where email = 'viewer.demo@example.org'`))[0].id;
  const page3 = (await admin.get(pagePath)).text;
  const bad = await admin.post('/admin/inquiries/assign-all', { _csrf: field(page3, '_csrf'), _once: field(page3, '_once'), back: listPath, [`row_${H.inquiryId}`]: String(outsider) });
  t.check('an owner who may not own inquiries is refused, nothing changed', bad.status === 400 && (await ownerOf(H.contactId)) === null, String(bad.status));
  const many = { _csrf: field(page3, '_csrf'), back: listPath };
  for (let i = 1; i <= 101; i += 1) many[`row_${900000 + i}`] = '';
  const tooMany = await admin.post('/admin/inquiries/assign-all', many);
  t.check('more than 100 rows is refused', tooMany.status === 400, String(tooMany.status));
  const nothing = await admin.post('/admin/inquiries/assign-all', { _csrf: field(page3, '_csrf'), back: listPath, [`row_${H.inquiryId}`]: '', [`row_${'x'}`]: '1', row_99999999999: '1' });
  t.check('only blank rows changes nothing and says so (no error)', nothing.status === 302 && (await ownerOf(H.contactId)) === null);

  // ------------------------------------------------------------------ single Assign
  const before3 = await lastMail();
  const pageOne = (await admin.get(`/admin/inquiries/${H.inquiryId}/assign?back=${encodeURIComponent(listPath)}`)).text;
  const noOwner = await admin.post(`/admin/contacts/${H.contactId}/owner`, { _csrf: field(pageOne, '_csrf'), _once: field(pageOne, '_once'), back: listPath, inquiry_id: String(H.inquiryId), form: 'assign', owner: '' });
  t.check('Assign with no owner chosen shows the Assign form again with a message', noOwner.status === 400 && noOwner.text.includes('Choose who should own this inquiry.') && noOwner.text.includes('Hello from Hotel'), String(noOwner.status));
  const saved = await admin.post(`/admin/contacts/${H.contactId}/owner`, { _csrf: field(pageOne, '_csrf'), _once: field(pageOne, '_once'), back: listPath, inquiry_id: String(H.inquiryId), form: 'assign', owner: String(editorId) });
  t.check('Assign saves through the Change Owner route and goes back to the list', saved.status === 302 && saved.location === listPath && (await ownerOf(H.contactId)) === editorId, `${saved.status} ${saved.location}`);
  t.check('...the owner was emailed once and the success message names them', (await mails('editor.demo@example.org', before3)).length === 1 && (await admin.get(listPath)).text.includes('They were emailed.'));
  t.check('...and the change is in the audit log', (await sql(`select count(*)::int n from core.audit_log where record_id = ? and summary like 'Assigned Assign Hotel to %'`, [String(H.contactId)]))[0].n === 1);
  const again = await admin.post(`/admin/contacts/${H.contactId}/owner`, { _csrf: field(pageOne, '_csrf'), back: listPath, inquiry_id: String(H.inquiryId), form: 'assign', owner: String(adminId) });
  t.check('Assign never takes a contact somebody already owns', again.status === 302 && (await ownerOf(H.contactId)) === editorId);
  const gone = await admin.get(`/admin/inquiries/${H.inquiryId}/assign?back=${encodeURIComponent(listPath)}`);
  t.check('opening Assign for an inquiry that now has an owner goes back to the list', gone.status === 302);
});
