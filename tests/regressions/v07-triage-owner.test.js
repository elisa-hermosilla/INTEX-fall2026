// v0.7: in AI triage the contact's current owner takes precedence.
//
//   - triage run for a contact that already has an owner does not put a
//     different owner forward
//   - an older suggestion that names someone else is shown as such, with the
//     real owner first
//   - Accept never records a different owner than the contact has, and never
//     changes who owns the contact
//   - a contact nobody owns still gets the AI's own pick

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const csrf = (html) => (html.match(/name="_csrf" value="([^"]*)"/) || [])[1];
  const idOf = async (email) => (await sql(`select id from core.staff_user where email = ?`, [email]))[0].id;
  const adminId = await idOf('admin.demo@example.org');
  const editorId = await idOf('editor.demo@example.org');
  const editorName = (await sql(`select first_name || ' ' || last_name as n from core.staff_user where id = ?`, [editorId]))[0].n;
  const adminName = (await sql(`select first_name || ' ' || last_name as n from core.staff_user where id = ?`, [adminId]))[0].n;

  const newContact = async (email, ownerId = null) => (await sql(`insert into crm.contact (first_name, last_name, email, contact_status_id, owner_user_id)
    values ('Owner', 'Test', ?, (select id from crm.contact_status where code = 'new'), ?) returning id`, [email, ownerId]))[0].id;
  const newInquiry = async (contactId) => (await sql(`insert into crm.inquiry (contact_id, inquiry_type_id, message, source_page, contact_consent_at, submitted_at)
    values (?, (select id from crm.inquiry_type where code = 'donor'), 'We would like to fund a clinic solar system.', '/get-involved', now(), now() - interval '3 days') returning id`, [contactId]))[0].id;
  const triage = async (inquiryId) => (await sql(`select suggested_owner_user_id s, final_owner_user_id f, decision from crm.ai_triage where inquiry_id = ?`, [inquiryId]))[0];
  const ownerOf = async (contactId) => (await sql(`select owner_user_id o from crm.contact where id = ?`, [contactId]))[0].o;
  const page = async (inquiryId) => (await admin.get(`/admin/inquiries/${inquiryId}`)).text;
  const ownerCell = (html) => ((/data-triage-owner>([\s\S]*?)<\/dd>/.exec(html) || [])[1] || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  // The mock AI would pick the type's usual owner; make that the admin, so a contact owned by the editor shows the difference.
  await sql(`update crm.inquiry_type set default_owner_user_id = ? where code = 'donor'`, [adminId]);

  // ------------------------------------------------------------------ 1. triage runs for a contact that already has an owner
  const owned = await newContact('owned.before@example.org', editorId);
  const inq1 = await newInquiry(owned);
  let html = await page(inq1);
  await admin.post(`/admin/inquiries/${inq1}/triage/retry`, { _csrf: csrf(html) });
  let row = await triage(inq1);
  t.check('triage ran', Boolean(row) && row.decision === 'pending', JSON.stringify(row));
  t.check('with an owner already there, the triage puts that owner forward, not the AI\'s pick', row.s === editorId, `${row.s} (editor ${editorId}, admin ${adminId})`);
  html = await page(inq1);
  t.check('the triage card names the current owner', ownerCell(html) === editorName, ownerCell(html));
  await admin.post(`/admin/inquiries/${inq1}/triage/accept`, { _csrf: csrf(html) });
  row = await triage(inq1);
  t.check('Accept records that owner and counts as accepted', row.f === editorId && row.decision === 'accepted', JSON.stringify(row));
  t.check('...and the contact still has the same owner', (await ownerOf(owned)) === editorId);

  // ------------------------------------------------------------------ 2. an owner is assigned after the triage named someone else
  const later = await newContact('owned.after@example.org', null);
  const inq2 = await newInquiry(later);
  html = await page(inq2);
  await admin.post(`/admin/inquiries/${inq2}/triage/retry`, { _csrf: csrf(html) });
  row = await triage(inq2);
  t.check('for a contact nobody owns, the AI\'s own pick is kept as the suggestion', row.s === adminId && row.decision === 'pending', JSON.stringify(row));
  // The owner changes without the triage being touched (as an older database, or another route, could leave it).
  await sql(`update crm.contact set owner_user_id = ? where id = ?`, [editorId, later]);
  html = await page(inq2);
  t.check('the card shows the current owner first and says who the AI suggested', ownerCell(html).startsWith(editorName) && ownerCell(html).includes('current owner') && ownerCell(html).includes(`the AI suggested ${adminName}`), ownerCell(html));
  await admin.post(`/admin/inquiries/${inq2}/triage/accept`, { _csrf: csrf(html) });
  row = await triage(inq2);
  t.check('Accept records the current owner, not the suggested one, and logs it as changed', row.f === editorId && row.decision === 'changed', JSON.stringify(row));
  t.check('...and the contact keeps its owner', (await ownerOf(later)) === editorId);

  // ------------------------------------------------------------------ 3. nobody owns the contact: nothing is assigned by Accept
  const free = await newContact('owned.never@example.org', null);
  const inq3 = await newInquiry(free);
  html = await page(inq3);
  await admin.post(`/admin/inquiries/${inq3}/triage/retry`, { _csrf: csrf(html) });
  html = await page(inq3);
  t.check('with no owner the card shows the AI\'s suggestion', ownerCell(html) === adminName, ownerCell(html));
  await admin.post(`/admin/inquiries/${inq3}/triage/accept`, { _csrf: csrf(html) });
  row = await triage(inq3);
  t.check('Accept keeps the suggestion on record and still assigns nobody', row.f === adminId && row.decision === 'accepted' && (await ownerOf(free)) === null, JSON.stringify(row));

  // ------------------------------------------------------------------ 4. Assign after that: the real choice is what the record holds
  const assignPage = (await admin.get(`/admin/inquiries/${inq3}/assign`)).text;
  const once = (assignPage.match(/name="_once" value="([^"]*)"/) || [])[1];
  await admin.post(`/admin/contacts/${free}/owner`, { _csrf: csrf(assignPage), form: 'assign', inquiry_id: String(inq3), owner: String(editorId), back: `/admin/inquiries/${inq3}`, ...(once ? { _once: once } : {}) });
  row = await triage(inq3);
  t.check('assigning someone else afterwards updates the record to the real owner', (await ownerOf(free)) === editorId && row.f === editorId && row.decision === 'changed', JSON.stringify(row));
});
