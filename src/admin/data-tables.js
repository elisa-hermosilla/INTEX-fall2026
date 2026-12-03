// "Manage data": one config entry per table.
//
// The list, add, edit and archive/restore screens under /admin/data are all
// generated from this file by src/routes/admin/data.js. To manage another
// table, add one entry here; no new route or template is needed.
//
// Entry options
//   slug        URL name: /admin/data/<slug>
//   table       schema-qualified table name
//   title       plural name shown on screens;  singular  one row's name
//   group       'records' | 'lookups' | 'logs' (how the index page groups it)
//   use         one line on the Manage Data card: what the data is used for
//   hidden      true = no card on the Manage Data page (v0.2). The screens
//               still exist at their address: for data that has its own page
//               (projects), fixed lists staff cannot usefully change, and
//               view-only logs.
//   home        where Back and "after saving" go, when not the generic list
//   describe    function(row) giving a short name for audit summaries
//   archive     how rows are retired instead of deleted:
//                 'archived'  = archived_at / archived_by columns
//                 'is_active' = is_active flag
//                 null        = rows cannot be archived
//   readOnly    true for logs and history: list and filters only
//   canCreate   false where new rows would have no meaning to the app
//   sort        default order, e.g. [['name', 'asc']]
//   search      text columns the search box looks in
//   filters     extra dropdown filters: names of fields below
//   list        names of the fields shown as list columns
//   defaults    function(req) giving column values set on create
//   note        one sentence shown above the list
//
// Field options
//   name, label, type, required, hint
//   type        text | textarea | markdown | number | date | datetime |
//               checkbox | select | photo | file
//   max         longest text allowed;  min / maxValue  number limits
//   integer     whole numbers only
//   lookup      for select: { table, label (column) or labelSql, order, whereRaw }
//   options     for select with fixed choices: [{ value, label }]
//   lockOnEdit  shown but not editable after creation (lookup codes)
//   unique      no other row may have the same value
//   slugFrom    fill from another field when left empty
//   timestamp   a date field stored in a timestamp column
//   minDate / maxDate   'YYYY-MM-DD' bounds for a date field (default 1900 to 2100)
//   uniqueTogether (table level)  field names that must be unique as a group

const STAFF = { table: 'core.staff_user', labelSql: "first_name || ' ' || last_name", order: 'first_name' };
// Owners must be active staff who may edit the CRM (team decision "Inquiry ownership").
const CRM_STAFF = {
  ...STAFF,
  whereRaw: 'is_active and exists (select 1 from core.user_role ur join core.role r on r.id = ur.role_id where ur.user_id = core.staff_user.id and r.can_edit_crm and r.is_active)',
};

const sortOrder = { name: 'sort_order', label: 'Sort order', type: 'number', integer: true, min: 0, maxValue: 9999, required: true, hint: 'Lower numbers come first.' };

// Lookup lists all look alike: a fixed code the app refers to, a label
// staff can reword, and a sort order. Values are deactivated, never deleted.
function lookupList(slug, table, title, singular, { labelColumn = 'label', canCreate = true, extra = [], note, use } = {}) {
  return {
    slug,
    table,
    title,
    singular,
    group: 'lookups',
    use,
    // Lists with a fixed set of values are built into the app: staff could
    // only reword a label, so they get no card on the Manage Data page.
    hidden: !use,
    describe: (row) => row[labelColumn],
    archive: 'is_active',
    canCreate,
    sort: [['sort_order', 'asc']],
    search: [labelColumn, 'code'],
    list: ['code', labelColumn, 'sort_order', ...extra.map((f) => f.name)],
    note: note || 'The code is what the app refers to, so it cannot be changed. The label is what people see.',
    fields: [
      { name: 'code', label: 'Code', type: 'text', max: 30, required: true, lockOnEdit: true, unique: true, pattern: /^[a-z0-9_]+$/, hint: 'Lowercase letters, numbers and underscores. Cannot be changed later.' },
      { name: labelColumn, label: 'Label', type: 'text', max: 100, required: true },
      sortOrder,
      ...extra,
    ],
  };
}

const options = (...values) => values.map((v) => ({ value: v, label: v.replace(/_/g, ' ') }));

module.exports = [
  // ---------------------------------------------------------------- main records
  {
    slug: 'projects',
    table: 'core.project',
    title: 'Projects & Businesses',
    singular: 'project',
    group: 'records',
    // Projects and businesses have their own page (/admin/projects); this
    // entry only supplies its add and edit form.
    hidden: true,
    home: '/admin/projects',
    describe: (row) => row.name,
    archive: 'is_active',
    sort: [['name', 'asc']],
    search: ['name', 'village'],
    filters: ['project_type_id', 'pillar_id'],
    list: ['name', 'project_type_id', 'pillar_id', 'village', 'province_id', 'start_date'],
    note: 'Field staff are assigned to projects on each user’s page under Users & Access. Changes made here go live immediately; use Site Management to draft a profile first.',
    fields: [
      { name: 'name', label: 'Name', type: 'text', max: 150, required: true },
      { name: 'slug', label: 'Web address name', type: 'text', max: 120, unique: true, slugFrom: 'name', pattern: /^[a-z0-9-]+$/, hint: 'Lowercase words joined by hyphens, used in /businesses/<name>. Leave empty to make it from the name.' },
      { name: 'project_type_id', label: 'Type', type: 'select', required: true, lookup: { table: 'core.project_type', label: 'label', order: 'sort_order' } },
      { name: 'pillar_id', label: 'Pillar', type: 'select', required: true, lookup: { table: 'core.pillar', label: 'name', order: 'sort_order' } },
      { name: 'description', label: 'Description', type: 'markdown', max: 5000, hint: 'What it does. Shown on the public site.' },
      { name: 'village', label: 'Village or community', type: 'text', max: 100 },
      { name: 'province_id', label: 'Province', type: 'select', required: true, lookup: { table: 'core.province', label: 'name', order: 'name' } },
      { name: 'latitude', label: 'Latitude', type: 'number', min: -90, maxValue: 90, hint: 'Map pin position, for example -9.4456. South is negative.' },
      { name: 'longitude', label: 'Longitude', type: 'number', min: -180, maxValue: 180, hint: 'For example 159.9729.' },
      { name: 'start_date', label: 'Start date', type: 'date', minDate: '1990-01-01', maxDate: '2100-12-31' },
      { name: 'photo_id', label: 'Cover photo', type: 'photo' },
    ],
  },
  {
    slug: 'organizations',
    table: 'crm.organization',
    title: 'Organizations and partners',
    singular: 'organization',
    group: 'records',
    use: 'Companies, churches and groups linked to contacts. Check one as a partner (and add its logo) to show it under Current partners on the Home page.',
    describe: (row) => row.name,
    archive: 'archived',
    sort: [['name', 'asc']],
    search: ['name', 'website'],
    list: ['name', 'website', 'is_public_partner', 'partner_sort_order', 'logo_photo_id'],
    note: 'Organizations checked as public partners appear under Current partners on the Home page, with their logo when one is uploaded.',
    fields: [
      { name: 'name', label: 'Name', type: 'text', max: 200, required: true, unique: true },
      { name: 'website', label: 'Website', type: 'text', max: 255, pattern: /^https?:\/\/\S+$/i, hint: 'Full address starting with https://' },
      { name: 'is_public_partner', label: 'Show as a current partner on the public site', type: 'checkbox' },
      { name: 'logo_photo_id', label: 'Logo', type: 'photo' },
      { name: 'partner_sort_order', label: 'Partner order', type: 'number', integer: true, min: 0, maxValue: 9999, hint: 'Lower numbers come first in the partner strip.' },
    ],
  },
  {
    slug: 'board-members',
    table: 'cms.board_member',
    title: 'Board and leadership',
    singular: 'board member',
    group: 'records',
    use: 'The people shown under Board and leadership on the About page. Add someone new or retire someone here.',
    describe: (row) => row.full_name,
    archive: 'is_active',
    sort: [['sort_order', 'asc']],
    search: ['full_name', 'title'],
    list: ['full_name', 'title', 'sort_order', 'photo_id'],
    note: 'Changes made here go live immediately. To draft a change first, edit the person under Site Management.',
    fields: [
      { name: 'full_name', label: 'Name', type: 'text', max: 100, required: true },
      { name: 'title', label: 'Title', type: 'text', max: 200, required: true },
      { name: 'bio', label: 'Short biography', type: 'markdown', max: 3000 },
      { name: 'photo_id', label: 'Photo', type: 'photo' },
      sortOrder,
    ],
  },
  {
    slug: 'documents',
    table: 'cms.document',
    title: 'Documents',
    singular: 'document',
    group: 'records',
    use: 'The PDFs on the public Documents page: annual reports, financial statements and governance documents.',
    describe: (row) => row.title,
    archive: 'archived',
    sort: [['year', 'desc'], ['title', 'asc']],
    search: ['title'],
    filters: ['document_type_id'],
    list: ['title', 'document_type_id', 'year', 'published_at', 'file_key'],
    note: 'A document appears on the public site once it has a published date and is not archived.',
    defaults: (req) => ({ uploaded_by: req.user.id }),
    fields: [
      { name: 'title', label: 'Title', type: 'text', max: 200, required: true },
      { name: 'document_type_id', label: 'Type', type: 'select', required: true, lookup: { table: 'cms.document_type', label: 'label', order: 'sort_order' } },
      { name: 'year', label: 'Year', type: 'number', integer: true, min: 1990, maxValue: 2100 },
      { name: 'file_key', label: 'PDF file', type: 'file', required: true },
      { name: 'published_at', label: 'Published on', type: 'date', timestamp: true, hint: 'Leave empty to keep the document private.' },
    ],
  },
  {
    slug: 'pillar-goals',
    table: 'cms.pillar_goal',
    title: 'Pillar goals',
    singular: 'goal',
    group: 'records',
    hidden: true, // edited (with draft and publish) on each focus area under Site Management
    describe: (row) => row.goal_text,
    archive: null,
    sort: [['pillar_id', 'asc'], ['sort_order', 'asc']],
    search: ['goal_text'],
    filters: ['pillar_id'],
    list: ['pillar_id', 'goal_text', 'sort_order'],
    note: 'Goals are also edited, with draft and publish, on each focus area under Site Management. Publishing there replaces the list.',
    fields: [
      { name: 'pillar_id', label: 'Pillar', type: 'select', required: true, lookup: { table: 'core.pillar', label: 'name', order: 'sort_order' } },
      { name: 'goal_text', label: 'Goal', type: 'textarea', max: 300, required: true },
      sortOrder,
    ],
  },
  {
    slug: 'rubric-criteria',
    table: 'uni.rubric_criterion',
    title: 'Rubric criteria',
    singular: 'criterion',
    group: 'records',
    use: 'What reviewers score university applications against, and how many points each part is worth.',
    describe: (row) => row.name,
    archive: 'is_active',
    sort: [['sort_order', 'asc']],
    search: ['name'],
    list: ['name', 'max_points', 'sort_order'],
    note: 'The one rubric reviewers score university applications against. Retire a criterion instead of changing its meaning, so past scores stay true.',
    fields: [
      { name: 'name', label: 'Name', type: 'text', max: 100, required: true },
      { name: 'description', label: 'What reviewers look for', type: 'textarea', max: 1000 },
      { name: 'max_points', label: 'Maximum points', type: 'number', integer: true, min: 1, maxValue: 1000, required: true },
      sortOrder,
    ],
  },
  {
    slug: 'provinces',
    table: 'core.province',
    title: 'Provinces',
    singular: 'province',
    group: 'records',
    use: 'The provinces a project or business can be placed in.',
    describe: (row) => row.name,
    archive: 'is_active',
    sort: [['name', 'asc']],
    search: ['name'],
    list: ['name'],
    fields: [{ name: 'name', label: 'Name', type: 'text', max: 100, required: true, unique: true }],
  },
  {
    slug: 'regions',
    table: 'crm.region',
    title: 'Countries and states',
    singular: 'region',
    group: 'records',
    use: 'The choices in the “Country / state” dropdown on the inquiry form, and the region shown on each contact.',
    describe: (row) => [row.country, row.state_province].filter(Boolean).join(' / '),
    archive: 'is_active',
    sort: [['country', 'asc'], ['state_province', 'asc']],
    search: ['country', 'state_province'],
    list: ['country', 'state_province'],
    note: 'The choices in the "Country / state" dropdown on the inquiry form.',
    // The same country and state (ignoring capitals) cannot be listed twice.
    uniqueTogether: ['country', 'state_province'],
    fields: [
      { name: 'country', label: 'Country', type: 'text', max: 100, required: true },
      { name: 'state_province', label: 'State or province', type: 'text', max: 100, hint: 'Leave empty for a whole country.' },
    ],
  },

  // ---------------------------------------------------------------- lookup lists
  lookupList('pillars', 'core.pillar', 'Pillars', 'pillar', { labelColumn: 'name', canCreate: false, note: 'The three pillars are built into the site, so none can be added here. Their page text is edited under Site Management.' }),
  lookupList('project-types', 'core.project_type', 'Project types', 'project type', { canCreate: false }),
  lookupList('entry-types', 'field.entry_type', 'Field entry types', 'entry type', { canCreate: false, note: 'The field app has built-in rules for each type, so types cannot be added here. Labels can be reworded.' }),
  lookupList('review-statuses', 'field.review_status', 'Review statuses', 'review status', { canCreate: false }),
  lookupList('edit-request-statuses', 'field.edit_request_status', 'Change request statuses', 'status', { canCreate: false }),
  lookupList('contact-statuses', 'crm.contact_status', 'Contact statuses', 'contact status', { canCreate: false }),
  lookupList('inquiry-types', 'crm.inquiry_type', 'Inquiry types', 'inquiry type', {
    use: 'The kinds of inquiry people can send, and the staff member who usually owns each kind.',
    extra: [{ name: 'default_owner_user_id', label: 'Usual owner', type: 'select', lookup: CRM_STAFF, hint: 'Preselected in Assign and Assign All when AI triage suggests nobody. Nothing is assigned automatically.' }],
  }),
  lookupList('support-types', 'crm.support_type', 'Types of support', 'support type', { use: 'The “How would you like to help?” choices on the inquiry form.' }),
  lookupList('giving-ranges', 'crm.giving_range', 'Giving ranges', 'giving range', { use: 'The gift size choices donors pick from on the inquiry form.' }),
  lookupList('likely-values', 'crm.likely_value', 'Likely values', 'likely value', { canCreate: false }),
  lookupList('document-types', 'cms.document_type', 'Document types', 'document type', { use: 'The headings documents are grouped under on the public Documents page.' }),
  lookupList('problem-statuses', 'uni.problem_status', 'University problem statuses', 'status', { canCreate: false }),
  lookupList('application-statuses', 'uni.application_status', 'University application statuses', 'status', { canCreate: false }),

  // ---------------------------------------------------------------- logs and history (view only)
  {
    slug: 'sign-ins',
    table: 'core.sign_in',
    title: 'Sign-ins',
    singular: 'sign-in',
    group: 'logs',
    hidden: true,
    readOnly: true,
    archive: null,
    sort: [['started_at', 'desc']],
    search: ['browser'],
    filters: ['user_id', 'app', 'outcome'],
    list: ['started_at', 'user_id', 'app', 'outcome', 'browser', 'ended_at', 'end_reason'],
    note: 'Every sign-in attempt, successful or not. This list cannot be changed.',
    fields: [
      { name: 'started_at', label: 'When', type: 'datetime' },
      { name: 'user_id', label: 'User', type: 'select', lookup: STAFF },
      { name: 'app', label: 'Signed in to', type: 'select', options: [{ value: 'admin', label: 'Admin site' }, { value: 'field', label: 'Field app' }] },
      { name: 'outcome', label: 'Result', type: 'select', options: options('success', 'bad_password', 'bad_code', 'locked') },
      { name: 'browser', label: 'Browser', type: 'text' },
      { name: 'ended_at', label: 'Ended', type: 'datetime' },
      { name: 'end_reason', label: 'How it ended', type: 'text' },
    ],
  },
  {
    slug: 'emails',
    table: 'crm.email_message',
    title: 'Emails sent',
    singular: 'email',
    group: 'logs',
    hidden: true,
    readOnly: true,
    archive: null,
    sort: [['created_at', 'desc']],
    search: ['to_email', 'subject'],
    filters: ['email_type', 'status'],
    list: ['created_at', 'to_email', 'email_type', 'subject', 'status', 'sent_by_user_id'],
    note: 'Every email the system has sent or tried to send. This list cannot be changed.',
    fields: [
      { name: 'created_at', label: 'When', type: 'datetime' },
      { name: 'to_email', label: 'To', type: 'text' },
      { name: 'email_type', label: 'Type', type: 'select', options: options('auto_reply', 'owner_notification', 'staff_reply', 'donor_update', 'mfa_code', 'invite', 'account_ready', 'password_reset', 'password_changed', 'university', 'other') },
      { name: 'subject', label: 'Subject', type: 'text' },
      { name: 'status', label: 'Status', type: 'select', options: options('queued', 'sent', 'failed') },
      { name: 'sent_by_user_id', label: 'Sent by', type: 'select', lookup: STAFF, emptyLabel: 'System' },
    ],
  },
  {
    slug: 'ai-calls',
    table: 'core.ai_call_log',
    title: 'AI calls',
    singular: 'AI call',
    group: 'logs',
    hidden: true,
    readOnly: true,
    archive: null,
    sort: [['created_at', 'desc']],
    search: ['model', 'error_message'],
    filters: ['feature', 'status'],
    list: ['created_at', 'feature', 'model', 'status', 'input_tokens', 'output_tokens', 'est_cost_usd', 'latency_ms', 'error_message'],
    note: 'Every call to the AI service, with its estimated cost. Used for the monthly cost and outage report. This list cannot be changed.',
    fields: [
      { name: 'created_at', label: 'When', type: 'datetime' },
      { name: 'feature', label: 'Feature', type: 'select', options: options('triage', 'reply_draft', 'donor_update') },
      { name: 'model', label: 'Model', type: 'text' },
      { name: 'status', label: 'Status', type: 'select', options: options('ok', 'error', 'timeout') },
      { name: 'input_tokens', label: 'Tokens in', type: 'number' },
      { name: 'output_tokens', label: 'Tokens out', type: 'number' },
      { name: 'est_cost_usd', label: 'Cost (USD)', type: 'number', decimals: 5 },
      { name: 'latency_ms', label: 'Time (ms)', type: 'number' },
      { name: 'error_message', label: 'Error', type: 'textarea' },
    ],
  },
  {
    slug: 'contact-status-history',
    table: 'crm.contact_status_history',
    title: 'Contact status history',
    singular: 'status change',
    group: 'logs',
    hidden: true,
    readOnly: true,
    archive: null,
    sort: [['changed_at', 'desc']],
    search: [],
    filters: ['to_status_id', 'changed_by'],
    list: ['changed_at', 'contact_id', 'from_status_id', 'to_status_id', 'changed_by'],
    note: 'Every status change on a contact. This list cannot be changed.',
    fields: [
      { name: 'changed_at', label: 'When', type: 'datetime' },
      { name: 'contact_id', label: 'Contact', type: 'select', lookup: { table: 'crm.contact', labelSql: "first_name || ' ' || last_name", order: 'first_name' } },
      { name: 'from_status_id', label: 'From', type: 'select', lookup: { table: 'crm.contact_status', label: 'label', order: 'sort_order' }, emptyLabel: 'New contact' },
      { name: 'to_status_id', label: 'To', type: 'select', lookup: { table: 'crm.contact_status', label: 'label', order: 'sort_order' } },
      { name: 'changed_by', label: 'Changed by', type: 'select', lookup: STAFF, emptyLabel: 'System' },
    ],
  },
];
