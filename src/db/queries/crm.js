// Queries for the Lite CRM: the inquiry inbox, contact lists, the CSV export
// and the dashboard's inquiry figures. Keeping them here keeps the routes
// readable and guarantees the inbox and the export apply the same filters.

const knex = require('../knex');
const inquiries = require('../../services/inquiries');

const PAGE_SIZE = 25;
// A contact in one of these stages still needs attention.
const OPEN_STATUSES = ['new', 'contacted', 'in_conversation'];

// The inbox tabs (v0.2). They replace the old owner filter: "Assigned to Me"
// is the default and shows only open items, so staff land on their own work.
const INBOX_TABS = ['mine', 'unassigned', 'all'];

/**
 * Reads the tab, search box and Filters pop-up from the query string. Used
 * by the inbox, the contact list and the CSV export so all three mean the
 * same thing.
 */
function parseFilters(query, user) {
  const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 200) : '');
  const id = (v) => (/^\d+$/.test(String(v || '')) ? Number(v) : null);
  const owner = text(query.owner);
  // "Show" is one choice in the Filters pop-up: the normal list, only overdue
  // inquiries, spam, or archived and erased contacts.
  const show = ['overdue', 'spam', 'archived'].includes(query.show) ? query.show : '';
  return {
    tab: INBOX_TABS.includes(query.tab) ? query.tab : 'mine',
    userId: user.id,
    q: text(query.q),
    type: id(query.type),
    status: id(query.status),
    pillar: id(query.pillar),
    // Contact list only: '' = anyone, 'unassigned', 'me', or a staff user id
    owner: owner === 'unassigned' || owner === 'me' ? owner : id(owner) ? String(id(owner)) : '',
    ownerId: owner === 'me' ? user.id : id(owner),
    show,
    overdueOnly: show === 'overdue',
    spam: show === 'spam',
    archived: show === 'archived',
    page: Math.max(1, id(query.page) || 1),
  };
}

/** The search and filters as query-string values, for pagination, tab and export links. */
function filterParams(f) {
  return { q: f.q, type: f.type, status: f.status, pillar: f.pillar, owner: f.owner, show: f.show };
}

// Conditions on the contact (alias c) and its organization (alias o).
function applyContactFilters(q, f) {
  if (f.q) {
    const like = `%${f.q.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`;
    q.where((w) => {
      w.whereRaw("lower(c.first_name || ' ' || c.last_name) like ?", [like]).orWhereRaw('lower(c.email) like ?', [like]).orWhereRaw('lower(o.name) like ?', [like]);
    });
  }
  if (f.status) q.where('c.contact_status_id', f.status);
  if (f.owner === 'unassigned') q.whereNull('c.owner_user_id');
  else if (f.ownerId) q.where('c.owner_user_id', f.ownerId);
  // Archived and erased contacts are hidden unless the Archived filter is on.
  if (f.archived) q.where((w) => w.whereNotNull('c.archived_at').orWhereNotNull('c.erased_at'));
  else q.whereNull('c.archived_at').whereNull('c.erased_at');
  return q;
}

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
  // items only. Spam and archived views skip that rule so nothing is hidden.
  const openOnly = !f.spam && !f.archived;
  if (tab === 'mine') {
    q.where('c.owner_user_id', f.userId);
    if (openOnly) q.whereIn('cs.code', OPEN_STATUSES);
  } else if (tab === 'unassigned') {
    q.whereNull('c.owner_user_id');
    if (openOnly) q.whereIn('cs.code', OPEN_STATUSES);
  }
  if (f.overdueOnly) q.whereNotNull('ov.inquiry_id');
  if (f.type) q.where('i.inquiry_type_id', f.type);
  if (f.pillar) q.whereExists(knex('inquiry_pillar as ip').whereRaw('ip.inquiry_id = i.id').andWhere('ip.pillar_id', f.pillar));
  return q;
}

/** How many inquiries each inbox tab holds with the current search and filters. */
async function inboxTabCounts(f) {
  const counts = await Promise.all(INBOX_TABS.map((tab) => inquiryBase(f, tab).count('* as n').first()));
  return Object.fromEntries(INBOX_TABS.map((tab, i) => [tab, Number(counts[i].n)]));
}

/** One page of the inbox: each row is one inquiry. */
async function listInquiries(f) {
  const total = Number((await inquiryBase(f).count('* as n').first()).n);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(f.page, pages);
  const q = inquiryBase(f).select(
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
  );
  // Overdue inquiries always lead, then newest first.
  q.orderByRaw('(ov.inquiry_id is not null) desc');
  const rows = await q.orderBy('i.submitted_at', 'desc').limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE);
  return { rows, total, page, pages, pageSize: PAGE_SIZE };
}

/** The four tiles above the inbox. */
async function inboxStats() {
  const live = () => knex('inquiry as i').join('contact as c', 'c.id', 'i.contact_id').where('i.is_spam', false).whereNull('c.archived_at').whereNull('c.erased_at');
  const yearStart = new Date(new Date().getFullYear(), 0, 1);
  const [week, weekUnassigned, overdue, talking, partners] = await Promise.all([
    live().where('i.submitted_at', '>', knex.raw("now() - interval '7 days'")).count('* as n').first(),
    live().where('i.submitted_at', '>', knex.raw("now() - interval '7 days'")).whereNull('c.owner_user_id').count('* as n').first(),
    live().join('v_overdue_inquiry as ov', 'ov.inquiry_id', 'i.id').count('* as n').first(),
    knex('contact as c').join('contact_status as cs', 'cs.id', 'c.contact_status_id').where('cs.code', 'in_conversation').whereNull('c.archived_at').whereNull('c.erased_at').select(knex.raw('count(*)::int as n'), knex.raw('count(distinct c.owner_user_id)::int as owners')).first(),
    knex('contact_status_history as h').join('contact_status as cs', 'cs.id', 'h.to_status_id').where('cs.code', 'partner_donor').andWhere('h.changed_at', '>=', yearStart).countDistinct('h.contact_id as n').first(),
  ]);
  return {
    newThisWeek: Number(week.n),
    newUnassigned: Number(weekUnassigned.n),
    overdue: Number(overdue.n),
    inConversation: talking.n,
    conversationOwners: talking.owners,
    partners: Number(partners.n),
    partnersSince: yearStart,
  };
}

function contactBase(f) {
  const q = knex('contact as c').join('contact_status as cs', 'cs.id', 'c.contact_status_id').leftJoin('organization as o', 'o.id', 'c.organization_id').leftJoin('staff_user as u', 'u.id', 'c.owner_user_id').leftJoin('region as r', 'r.id', 'c.region_id');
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
    .orderBy(['c.first_name', 'c.last_name'])
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  return { rows, total, page, pages, pageSize: PAGE_SIZE };
}

/** Every contact matching the filters, with the extra columns the CSV needs. */
function exportContacts(f) {
  return contactBase(f)
    .select([
      ...CONTACT_COLUMNS,
      knex.raw("(select string_agg(distinct p.name, '; ') from inquiry i join inquiry_pillar ip on ip.inquiry_id = i.id join pillar p on p.id = ip.pillar_id where i.contact_id = c.id) as pillars"),
      knex.raw("(select string_agg(distinct st.label, '; ') from inquiry i join inquiry_support_type s on s.inquiry_id = i.id join support_type st on st.id = s.support_type_id where i.contact_id = c.id) as support_types"),
    ])
    .orderBy(['c.first_name', 'c.last_name']);
}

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
 * Inquiry figures for the admin dashboard.
 * Returns { openInquiries, overdueInquiries, unassigned[], assignedToMe[] };
 * list items are { id, contactName, typeLabel, submitted_at,
 * businessDaysWaiting, isOverdue }.
 */
async function dashboardData(user) {
  const live = () => knex('inquiry as i').join('contact as c', 'c.id', 'i.contact_id').where('i.is_spam', false).whereNull('c.archived_at').whereNull('c.erased_at');
  const unanswered = () =>
    live()
      .join('inquiry_type as t', 't.id', 'i.inquiry_type_id')
      .leftJoin('v_overdue_inquiry as ov', 'ov.inquiry_id', 'i.id')
      .whereNull('i.first_response_at')
      // Overdue items first, then oldest first: the ones waiting longest lead.
      .orderByRaw('(ov.inquiry_id is not null) desc')
      .orderBy('i.submitted_at')
      .select('i.id', 'i.submitted_at', 'c.first_name', 'c.last_name', 't.label as type_label', 'ov.inquiry_id as overdue_id');
  const shape = (row) => ({
    id: row.id,
    contactName: `${row.first_name} ${row.last_name}`.replace(/ -$/, ''),
    typeLabel: row.type_label,
    submitted_at: row.submitted_at,
    businessDaysWaiting: inquiries.businessDaysSince(row.submitted_at),
    isOverdue: row.overdue_id !== null,
  });

  const [open, overdue, unassigned, mine] = await Promise.all([
    live().join('contact_status as cs', 'cs.id', 'c.contact_status_id').whereIn('cs.code', OPEN_STATUSES).count('* as n').first(),
    live().join('v_overdue_inquiry as ov', 'ov.inquiry_id', 'i.id').count('* as n').first(),
    unanswered().whereNull('c.owner_user_id').limit(20),
    unanswered().where('c.owner_user_id', user.id).limit(50),
  ]);
  return {
    openInquiries: Number(open.n),
    overdueInquiries: Number(overdue.n),
    unassigned: unassigned.map(shape),
    assignedToMe: mine.map(shape),
  };
}

module.exports = { parseFilters, filterParams, listInquiries, inboxTabCounts, inboxStats, listContacts, contactTabCounts, exportContacts, filterOptions, dashboardData, PAGE_SIZE, OPEN_STATUSES };
