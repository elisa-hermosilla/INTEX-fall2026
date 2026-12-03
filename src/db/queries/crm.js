// Queries for the Lite CRM: the inbox, contact lists, the CSV export, the
// dashboard's inquiry figures and the sidebar badge.
//
// ONE DEFINITION (v0.4, CRM-01). Before, the dashboard cards, the inbox tabs,
// the sidebar badge and the owner pop-up's "(3 open)" each counted in their
// own way, so the same word ("open", "overdue", "unassigned") gave four
// different numbers. Now they are all built from inquiryBase() below:
//
//   live        a real inquiry (not spam) of a contact who is not archived and
//               not erased
//   open        live, and the contact's status is New, Contacted or In conversation
//   overdue     live, and in report.v_overdue_inquiry (no reply after 5 business days)
//   unassigned  open, and the contact has no owner
//   mine        open, and the contact's owner is the signed-in person
//
// A dashboard card, a tab badge and the badge in the sidebar are each the
// number of rows of the list they link to, because they are the same query:
// the count is count(*) of inquiryBase(filters) and the list is the rows of
// inquiryBase(filters). Do not write another count somewhere else; call these.

const knex = require('../knex');
const inquiries = require('../../services/inquiries');
const validation = require('../../validation');

const PAGE_SIZE = 25;
// A contact in one of these stages still needs attention.
const OPEN_STATUSES = ['new', 'contacted', 'in_conversation'];

// The inbox tabs (v0.2). "Assigned to Me" is the default and shows only open
// items, so staff land on their own work.
const INBOX_TABS = ['mine', 'unassigned', 'all'];
const SHOW_VALUES = ['open', 'overdue', 'spam', 'archived'];
const SEARCH_MAX = 200;

/** A person's name for display: one name stays one name (no "-", no trailing space). */
function fullName(first, last) {
  const tail = String(last === null || last === undefined ? '' : last).trim();
  return [String(first || '').trim(), tail === '-' ? '' : tail].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------- search
// Search ignores accents and apostrophe style ("Fa’asavalu" is found by
// "faasavalu" and "fa'asavalu") and matches words in any order ("iro grace"
// finds Grace Iro). The same folding is done twice: in JavaScript on what was
// typed, and in SQL (translate) on the stored text, from one character table
// so the two can never disagree. The unaccent extension is not used because a
// managed database may not allow installing it.
const FOLD_FROM = [];
const FOLD_TO = [];
const SPECIAL = { đ: 'd', ı: 'i', ł: 'l', ø: 'o', æ: 'a', œ: 'o', ß: 's' };
for (const ch of 'àáâãäåāăąçćčďđèéêëēĕėęěìíîïĩīĭįıłñńňòóôõöøōŏőŕřśšşťùúûüũūŭůűųýÿźžż') {
  const base = SPECIAL[ch] || ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
  FOLD_FROM.push(ch, ch.toUpperCase());
  FOLD_TO.push(base, base);
}
// Apostrophes of every style are put LAST and have no partner in FOLD_TO:
// PostgreSQL's translate() deletes characters that have no replacement.
const APOSTROPHES = ["'", '’', '‘', 'ʼ', '`', '´'];
const FOLD_FROM_SQL = FOLD_FROM.concat(APOSTROPHES).join('');
const FOLD_TO_SQL = FOLD_TO.join('');
const FOLD_MAP = new Map(FOLD_FROM.map((c, i) => [c, FOLD_TO[i]]));

/** Lower case, no accents, no apostrophes, single spaces. */
function fold(text) {
  let out = '';
  for (const ch of String(text || '')) {
    if (APOSTROPHES.includes(ch)) continue;
    out += FOLD_MAP.has(ch) ? FOLD_MAP.get(ch) : ch;
  }
  return out.toLowerCase().replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------- filters
/**
 * Reads the tab, search box and Filters pop-up from the query string. Used
 * by the inbox, the contact list, the CSV export and the dashboard so all of
 * them mean the same thing. Ids outside the database's range are ignored
 * (they cannot match anything), never sent to the database.
 */
function parseFilters(query, user) {
  const q = (query && typeof query === 'object' ? query : {});
  const typed = typeof q.q === 'string' ? q.q.trim() : '';
  const tooLong = validation.length(typed) > SEARCH_MAX;
  const owner = typeof q.owner === 'string' ? q.owner.trim() : '';
  const ownerId = validation.toId(owner);
  // "Show" is one choice in the Filters pop-up: the normal list, only open,
  // only overdue inquiries, spam, or archived and erased contacts.
  const show = typeof q.show === 'string' && SHOW_VALUES.includes(q.show) ? q.show : '';
  return {
    tab: typeof q.tab === 'string' && INBOX_TABS.includes(q.tab) ? q.tab : 'mine',
    userId: user.id,
    // Over-long search text is refused (with a message on the page), not cut.
    q: tooLong ? '' : typed,
    qTooLong: tooLong,
    type: validation.toSmallId(q.type),
    status: validation.toSmallId(q.status),
    pillar: validation.toSmallId(q.pillar),
    // Contact list only: '' = anyone, 'unassigned', 'me', or a staff user id
    owner: owner === 'unassigned' || owner === 'me' ? owner : ownerId ? String(ownerId) : '',
    ownerId: owner === 'me' ? user.id : ownerId,
    show,
    openOnly: show === 'open',
    overdueOnly: show === 'overdue',
    spam: show === 'spam',
    archived: show === 'archived',
    page: validation.toId(q.page) || 1,
  };
}

/** The search and filters as query-string values, for pagination, tab and export links. */
function filterParams(f) {
  return { q: f.q, type: f.type, status: f.status, pillar: f.pillar, owner: f.owner, show: f.show };
}

// Conditions on the contact (alias c) and its organization (alias o).
function applyContactFilters(q, f) {
  if (f.q) {
    // Every word must appear somewhere in name, email or organization, in any order.
    const hay = "lower(translate(c.first_name || ' ' || c.last_name || ' ' || c.email || ' ' || coalesce(o.name, ''), ?, ?))";
    for (const word of fold(f.q).split(' ').slice(0, 10)) {
      q.whereRaw(`${hay} like ?`, [FOLD_FROM_SQL, FOLD_TO_SQL, `%${word.replace(/[%_\\]/g, '\\$&')}%`]);
    }
  }
  if (f.status) q.where('c.contact_status_id', f.status);
  if (f.owner === 'unassigned') q.whereNull('c.owner_user_id');
  else if (f.ownerId) q.where('c.owner_user_id', f.ownerId);
  // Archived and erased contacts are hidden unless the Archived filter is on.
  if (f.archived) q.where((w) => w.whereNotNull('c.archived_at').orWhereNotNull('c.erased_at'));
  else q.whereNull('c.archived_at').whereNull('c.erased_at');
  return q;
}

// ---------------------------------------------------------------- the one inquiry query
// tab: which inbox tab to count or list (defaults to the one being shown).
function inquiryBase(f, tab = f.tab) {
  const q = knex('inquiry as i')
    .join('contact as c', 'c.id', 'i.contact_id')
    .join('inquiry_type as t', 't.id', 'i.inquiry_type_id')
    .join('contact_status as cs', 'cs.id', 'c.contact_status_id')
    .leftJoin('organization as o', 'o.id', 'c.organization_id')
    .leftJoin('staff_user as u', 'u.id', 'c.owner_user_id')
    .leftJoin('v_overdue_inquiry as ov', 'ov.inquiry_id', 'i.id');
  // The owner comes from the tab here, never from the contact list's owner filter.
  applyContactFilters(q, { ...f, owner: '', ownerId: null });
  q.where('i.is_spam', f.spam);
  // "Assigned to Me" and "Unassigned" are work queues, so they hold open
  // items only, and so does Show: Open. Spam and archived views skip that
  // rule so nothing is hidden.
  const openOnly = !f.spam && !f.archived;
  if (tab === 'mine') {
    q.where('c.owner_user_id', f.userId);
    if (openOnly) q.whereIn('cs.code', OPEN_STATUSES);
  } else if (tab === 'unassigned') {
    q.whereNull('c.owner_user_id');
    if (openOnly) q.whereIn('cs.code', OPEN_STATUSES);
  }
  if (f.openOnly) q.whereIn('cs.code', OPEN_STATUSES);
  if (f.overdueOnly) q.whereNotNull('ov.inquiry_id');
  if (f.type) q.where('i.inquiry_type_id', f.type);
  if (f.pillar) q.whereExists(knex('inquiry_pillar as ip').whereRaw('ip.inquiry_id = i.id').andWhere('ip.pillar_id', f.pillar));
  return q;
}

/** How many rows inquiryBase(f, tab) has. */
async function countInquiries(f, tab = f.tab) {
  return Number((await inquiryBase(f, tab).count('* as n').first()).n);
}

/** How many inquiries each inbox tab holds with the current search and filters. */
async function inboxTabCounts(f) {
  const counts = await Promise.all(INBOX_TABS.map((tab) => countInquiries(f, tab)));
  return Object.fromEntries(INBOX_TABS.map((tab, i) => [tab, counts[i]]));
}

// The columns and order of an inbox row. The dashboard widgets use exactly
// this too, so the top of a dashboard list is the top of the inbox list.
function selectInquiryRows(q) {
  return (
    q
      .select(
        'i.id',
        'i.submitted_at',
        'i.is_spam',
        'i.first_response_at',
        'c.id as contact_id',
        'c.first_name',
        'c.last_name',
        'c.owner_user_id',
        'c.archived_at',
        'c.erased_at',
        'o.name as organization',
        't.label as type_label',
        'cs.code as status_code',
        'cs.label as status_label',
        'u.first_name as owner_first',
        'u.last_name as owner_last',
        'ov.business_days_waiting',
        knex.raw("(select string_agg(p.name, ', ' order by p.sort_order) from inquiry_pillar ip join pillar p on p.id = ip.pillar_id where ip.inquiry_id = i.id) as pillars"),
        knex.raw('(select count(*)::int from inquiry e where e.contact_id = c.id and e.submitted_at < i.submitted_at) as earlier'),
        knex.raw('exists (select 1 from ai_triage a where a.inquiry_id = i.id) as triaged')
      )
      // Overdue inquiries lead, the longest-waiting first; then the rest, newest
      // first. The id breaks ties so a row can never repeat or vanish between
      // two pages (v0.4: every list order ends with the id).
      .orderByRaw('(ov.inquiry_id is not null) desc')
      .orderByRaw('case when ov.inquiry_id is not null then i.submitted_at end asc')
      .orderBy([{ column: 'i.submitted_at', order: 'desc' }, { column: 'i.id', order: 'desc' }])
  );
}

/** One page of the inbox: each row is one inquiry. */
async function listInquiries(f) {
  const total = await countInquiries(f);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(f.page, pages);
  const rows = await selectInquiryRows(inquiryBase(f)).limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE);
  return { rows, total, page, pages, pageSize: PAGE_SIZE };
}

/** The four tiles above the inbox. */
async function inboxStats(user) {
  const live = () => knex('inquiry as i').join('contact as c', 'c.id', 'i.contact_id').where('i.is_spam', false).whereNull('c.archived_at').whereNull('c.erased_at');
  const yearStart = new Date(new Date().getFullYear(), 0, 1);
  const [week, weekUnassigned, overdue, talking, partners] = await Promise.all([
    live().where('i.submitted_at', '>', knex.raw("now() - interval '7 days'")).count('* as n').first(),
    live().where('i.submitted_at', '>', knex.raw("now() - interval '7 days'")).whereNull('c.owner_user_id').count('* as n').first(),
    // The tile links to the Overdue list, so it is that list's count.
    countInquiries(parseFilters({ tab: 'all', show: 'overdue' }, user)),
    knex('contact as c').join('contact_status as cs', 'cs.id', 'c.contact_status_id').where('cs.code', 'in_conversation').whereNull('c.archived_at').whereNull('c.erased_at').select(knex.raw('count(*)::int as n'), knex.raw('count(distinct c.owner_user_id)::int as owners')).first(),
    knex('contact_status_history as h').join('contact_status as cs', 'cs.id', 'h.to_status_id').where('cs.code', 'partner_donor').andWhere('h.changed_at', '>=', yearStart).countDistinct('h.contact_id as n').first(),
  ]);
  return {
    newThisWeek: Number(week.n),
    newUnassigned: Number(weekUnassigned.n),
    overdue,
    inConversation: talking.n,
    conversationOwners: talking.owners,
    partners: Number(partners.n),
    partnersSince: yearStart,
  };
}

// ---------------------------------------------------------------- contacts
function contactJoins() {
  return knex('contact as c').join('contact_status as cs', 'cs.id', 'c.contact_status_id').leftJoin('organization as o', 'o.id', 'c.organization_id').leftJoin('staff_user as u', 'u.id', 'c.owner_user_id').leftJoin('region as r', 'r.id', 'c.region_id');
}

function contactBase(f) {
  const q = contactJoins();
  applyContactFilters(q, f);
  // Inquiry-level filters carried over from the inbox: keep contacts that
  // have at least one matching inquiry.
  if (f.type || f.pillar || f.spam || f.overdueOnly) {
    q.whereExists(
      knex('inquiry as i')
        .whereRaw('i.contact_id = c.id')
        .andWhere('i.is_spam', f.spam)
        .modify((s) => {
          if (f.type) s.where('i.inquiry_type_id', f.type);
          if (f.overdueOnly) s.whereExists(knex('v_overdue_inquiry as ov').whereRaw('ov.inquiry_id = i.id'));
          if (f.pillar) s.whereExists(knex('inquiry_pillar as ip').whereRaw('ip.inquiry_id = i.id').andWhere('ip.pillar_id', f.pillar));
        })
    );
  }
  return q;
}

const CONTACT_COLUMNS = [
  'c.id',
  'c.first_name',
  'c.last_name',
  'c.email',
  'c.phone',
  'c.job_title',
  'c.newsletter_opt_in_at',
  'c.archived_at',
  'c.erased_at',
  'c.created_at',
  'o.name as organization',
  'cs.code as status_code',
  'cs.label as status_label',
  'u.first_name as owner_first',
  'u.last_name as owner_last',
  'r.country',
  'r.state_province',
  knex.raw('(select count(*)::int from inquiry i where i.contact_id = c.id) as inquiry_count'),
  knex.raw('(select min(i.submitted_at) from inquiry i where i.contact_id = c.id) as first_inquiry_at'),
  knex.raw('(select max(i.submitted_at) from inquiry i where i.contact_id = c.id) as latest_inquiry_at'),
];

/** How many contacts are active and how many are archived or erased, with the current search and filters. */
async function contactTabCounts(f) {
  const [active, archived] = await Promise.all([contactBase({ ...f, archived: false }).count('* as n').first(), contactBase({ ...f, archived: true }).count('* as n').first()]);
  return { active: Number(active.n), archived: Number(archived.n) };
}

/** One page of the contact list. */
async function listContacts(f) {
  const total = Number((await contactBase(f).count('* as n').first()).n);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(f.page, pages);
  const rows = await contactBase(f)
    .select(CONTACT_COLUMNS)
    .orderBy([{ column: 'c.first_name' }, { column: 'c.last_name' }, { column: 'c.id' }])
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  return { rows, total, page, pages, pageSize: PAGE_SIZE };
}

// ---------------------------------------------------------------- export (CRM-10)
// Two choices, both admin-only, same columns:
//   view  exactly what is on screen: the tab, search and filters of the page
//         the button was on. From the inbox that is the contacts who have at
//         least one inquiry in the list; from the contact list it is that list.
//   all   every contact, including staff-added ones with no inquiry; archived
//         and erased contacts are left out.
// The count shown on each choice and the rows of the file come from the same
// query below, so they cannot differ.
function exportBase(choice) {
  if (choice.scope === 'all') return contactJoins().whereNull('c.archived_at').whereNull('c.erased_at');
  const f = choice.filters;
  if (choice.from === 'contacts') return contactBase(f);
  return contactJoins().whereIn('c.id', inquiryBase(f).clearSelect().clearOrder().select('c.id'));
}

/** How many contacts an export choice holds. */
async function countExport(choice) {
  return Number((await exportBase(choice).count('* as n').first()).n);
}

/** The contacts of an export choice, with the extra columns the CSV needs. */
function exportContacts(choice) {
  return exportBase(choice)
    .select([
      ...CONTACT_COLUMNS,
      knex.raw("(select string_agg(distinct p.name, '; ') from inquiry i join inquiry_pillar ip on ip.inquiry_id = i.id join pillar p on p.id = ip.pillar_id where i.contact_id = c.id) as pillars"),
      knex.raw("(select string_agg(distinct st.label, '; ') from inquiry i join inquiry_support_type s on s.inquiry_id = i.id join support_type st on st.id = s.support_type_id where i.contact_id = c.id) as support_types"),
    ])
    .orderBy([{ column: 'c.first_name' }, { column: 'c.last_name' }, { column: 'c.id' }]);
}

// ---------------------------------------------------------------- lookups for forms
/** Lookup lists for the filter forms. */
async function filterOptions() {
  const [types, statuses, pillars, owners] = await Promise.all([
    knex('inquiry_type').orderBy('sort_order').select('id', 'code', 'label', 'is_active'),
    knex('contact_status').orderBy('sort_order').select('id', 'code', 'label'),
    knex('pillar').orderBy('sort_order').select('id', 'code', 'name'),
    inquiries.ownerCandidates(),
  ]);
  return { types, statuses, pillars, owners };
}

/**
 * People who can be chosen as an owner, with "(N open)" worked out by the
 * shared definition of open (the same inquiries the "Assigned to Me" tab
 * shows for that person). If the contact's CURRENT owner is no longer a valid
 * choice (deactivated, or no longer allowed to edit the CRM) they are added
 * at the end, marked `deactivated: true`, so a form can show
 * "[name] (deactivated)" and keep them (v0.4, CRM-03). They are never offered
 * for a new choice: the form only keeps them while they are the current owner.
 */
async function ownerChoices(user, currentOwnerId = null) {
  const [owners, counts] = await Promise.all([
    inquiries.ownerCandidates(),
    inquiryBase(parseFilters({ tab: 'all', show: 'open' }, user)).clearSelect().clearOrder().select('c.owner_user_id').count('* as n').groupBy('c.owner_user_id'),
  ]);
  const byOwner = new Map(counts.map((r) => [r.owner_user_id, Number(r.n)]));
  const list = owners.map((o) => ({ id: o.id, first_name: o.first_name, last_name: o.last_name, email: o.email, open_inquiries: byOwner.get(o.id) || 0, deactivated: false }));
  if (currentOwnerId && !list.some((o) => o.id === currentOwnerId)) {
    const gone = await knex('staff_user').where({ id: currentOwnerId }).first('id', 'first_name', 'last_name', 'email', 'is_active');
    if (gone) list.push({ id: gone.id, first_name: gone.first_name, last_name: gone.last_name, email: gone.email, open_inquiries: byOwner.get(gone.id) || 0, deactivated: true, reason: gone.is_active ? 'no longer allowed to edit the CRM' : 'deactivated' });
  }
  return list;
}

// ---------------------------------------------------------------- assigning (v0.5)
const ASSIGN_ALL_MAX = 100;

/**
 * What the Assign All pop-up lists: the Unassigned tab with the current
 * search and filters, ALL pages of it, one row per CONTACT (the owner lives on
 * the contact, so two unassigned inquiries of one person are one assignment).
 * The row shows the contact's oldest unassigned inquiry; `more` counts the
 * others. The oldest ASSIGN_ALL_MAX rows are returned, with the true totals.
 * Spam and archived views are never assignable, so they return nothing.
 * `suggested` is the AI's suggested owner (null when there is none) and
 * `usual_owner` the inquiry type's usual owner. Since v0.6 nothing is assigned
 * automatically; the two are only used to preselect an owner, in that order.
 */
async function assignAllRows(f) {
  if (f.spam || f.archived) return { rows: [], contacts: 0, inquiries: 0, max: ASSIGN_ALL_MAX };
  const found = await inquiryBase({ ...f, tab: 'unassigned' }, 'unassigned')
    .leftJoin('ai_triage as a', 'a.inquiry_id', 'i.id')
    .select(
      'i.id',
      'i.submitted_at',
      'c.id as contact_id',
      'c.first_name',
      'c.last_name',
      't.label as type_label',
      'a.suggested_owner_user_id as suggested',
      't.default_owner_user_id as usual_owner',
      knex.raw("(select string_agg(p.name, ', ' order by p.sort_order) from inquiry_pillar ip join pillar p on p.id = ip.pillar_id where ip.inquiry_id = i.id) as pillars")
    )
    .orderBy([{ column: 'i.submitted_at' }, { column: 'i.id' }])
    .limit(5000);
  const byContact = new Map();
  for (const r of found) {
    const row = byContact.get(r.contact_id);
    if (!row) byContact.set(r.contact_id, { ...r, more: 0 });
    else {
      row.more += 1;
      if (!row.suggested && r.suggested) row.suggested = r.suggested; // the first suggestion any of them has
    }
  }
  const all = [...byContact.values()];
  return { rows: all.slice(0, ASSIGN_ALL_MAX), contacts: all.length, inquiries: found.length, max: ASSIGN_ALL_MAX };
}

/** One inquiry with what the Assign pop-up previews: who, what, when and the start of the message. */
function inquiryPreview(id) {
  return knex('inquiry as i')
    .join('contact as c', 'c.id', 'i.contact_id')
    .join('inquiry_type as t', 't.id', 'i.inquiry_type_id')
    .join('contact_status as cs', 'cs.id', 'c.contact_status_id')
    .leftJoin('organization as o', 'o.id', 'c.organization_id')
    .leftJoin('ai_triage as a', 'a.inquiry_id', 'i.id')
    .where('i.id', id)
    .first(
      'i.id',
      'i.message',
      'i.submitted_at',
      'i.is_spam',
      'c.id as contact_id',
      'c.first_name',
      'c.last_name',
      'c.email',
      'c.phone',
      'c.owner_user_id',
      'c.archived_at',
      'c.erased_at',
      'o.name as organization',
      't.label as type_label',
      'cs.code as status_code',
      'a.suggested_owner_user_id as suggested',
      't.default_owner_user_id as usual_owner',
      knex.raw("(select string_agg(p.name, ', ' order by p.sort_order) from inquiry_pillar ip join pillar p on p.id = ip.pillar_id where ip.inquiry_id = i.id) as pillars"),
      knex.raw('(select count(*)::int from inquiry e where e.contact_id = c.id and e.submitted_at < i.submitted_at) as earlier')
    );
}

// ---------------------------------------------------------------- dashboard and sidebar
/**
 * Inquiry figures for the admin dashboard. Every number is a count of the
 * list its card links to (see the definitions at the top of this file), and
 * the two widget lists are the first rows of the inbox's own tabs.
 * Returns { counts: { open, overdue, mine, unassigned }, mine, unassigned }
 * where mine and unassigned are { rows, total }.
 */
async function dashboardData(user, shown = 10) {
  const fOpen = parseFilters({ tab: 'all', show: 'open' }, user);
  const fOverdue = parseFilters({ tab: 'all', show: 'overdue' }, user);
  const fMine = parseFilters({ tab: 'mine' }, user);
  const fUnassigned = parseFilters({ tab: 'unassigned' }, user);
  const [open, overdue, mineTotal, unassignedTotal, mineRows, unassignedRows] = await Promise.all([
    countInquiries(fOpen),
    countInquiries(fOverdue),
    countInquiries(fMine),
    countInquiries(fUnassigned),
    selectInquiryRows(inquiryBase(fMine)).limit(shown),
    selectInquiryRows(inquiryBase(fUnassigned)).limit(shown),
  ]);
  return {
    counts: { open, overdue, mine: mineTotal, unassigned: unassignedTotal },
    mine: { rows: mineRows, total: mineTotal },
    unassigned: { rows: unassignedRows, total: unassignedTotal },
  };
}

/**
 * The number on the Inquiries item in the sidebar: the open inquiries
 * assigned to the signed-in person, which is exactly the list the item opens
 * (the "Assigned to Me" tab is the inbox's default).
 */
async function sidebarBadge(user) {
  return countInquiries(parseFilters({ tab: 'mine' }, user));
}

module.exports = {
  parseFilters,
  filterParams,
  fullName,
  fold,
  listInquiries,
  countInquiries,
  inquiryBase,
  inboxTabCounts,
  inboxStats,
  listContacts,
  contactTabCounts,
  countExport,
  exportContacts,
  filterOptions,
  ownerChoices,
  assignAllRows,
  inquiryPreview,
  ASSIGN_ALL_MAX,
  dashboardData,
  sidebarBadge,
  PAGE_SIZE,
  OPEN_STATUSES,
};
