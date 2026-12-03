// Small helpers available in every EJS template (attached to app.locals).
// Keeping them here keeps templates focused on markup.

// Inline SVG icons: one request-free, tiny set drawn in the current text
// color. Paths are simple 24x24 line drawings.
const config = require('./config');
const submitOnce = require('./services/submit-once');
const stale = require('./services/stale');

const ICONS = {
  filter: '<path d="M4 5h16l-6 7.500V19l-4-2v-4.500z"/>',
  'arrow-left': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  'graduation-cap': '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5"/><path d="M22 9v6"/>',
  droplet: '<path d="M12 3s6 6.2 6 11a6 6 0 0 1-12 0c0-4.8 6-11 6-11z"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
  'map-pin': '<path d="M12 21s7-6.1 7-11.5a7 7 0 0 0-14 0C5 14.900 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.500"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  shield: '<path d="M12 3l8 3v6c0 4.500-3.200 8-8 9-4.800-1-8-4.500-8-9V6z"/>',
  check: '<path d="M5 12.500l4.500 4.500L19 7.500"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  smartphone: '<rect x="7" y="2.500" width="10" height="19" rx="2"/><path d="M11 18h2"/>',
  phone: '<path d="M6.500 3h3l1.500 4.500-2 1.500a12 12 0 0 0 6 6l1.500-2 4.500 1.500v3a2 2 0 0 1-2 2C10.500 19.500 4.500 13.500 4.500 5a2 2 0 0 1 2-2z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pencil: '<path d="M4 20l1-4L16.500 4.500a2.100 2.100 0 0 1 3 3L8 19z"/>',
  users: '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20c.500-3.500 3-5.500 6.500-5.500s6 2 6.500 5.500"/><path d="M16 4.800a3.500 3.500 0 0 1 0 6.400M18.500 14.800c1.700.800 2.700 2.500 3 5.200"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.500 6h.010M3.500 12h.010M3.500 18h.010"/>',
  'bar-chart': '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  search: '<circle cx="11" cy="11" r="6.500"/><path d="M16 16l4.500 4.500"/>',
  'chevron-down': '<path d="M6 9l6 6 6-6"/>',
  'chevron-left': '<path d="M15 6l-6 6 6 6"/>',
  'chevron-right': '<path d="M9 6l6 6-6 6"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  sparkle: '<path d="M12 3l1.800 5.200L19 10l-5.200 1.800L12 17l-1.800-5.200L5 10l5.200-1.800z"/><path d="M19 16l.700 1.800 1.800.700-1.800.700L19 21l-.700-1.800-1.800-.700 1.800-.700z"/>',
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.900 4.900l2.100 2.100M17 17l2.100 2.100M4.900 19.100L7 17M17 7l2.100-2.100"/>',
  wifi: '<path d="M2.500 9a15 15 0 0 1 19 0M6 12.500a10 10 0 0 1 12 0M9.500 16a5 5 0 0 1 5 0"/><path d="M12 19.500h.010"/>',
  'wifi-off': '<path d="M3 3l18 18"/><path d="M2.500 9a15 15 0 0 1 4-2.600M10.500 5.100A15 15 0 0 1 21.500 9M6 12.500a10 10 0 0 1 3-1.800M14.500 10.900a10 10 0 0 1 3.500 1.600M9.500 16a5 5 0 0 1 5 0"/><path d="M12 19.500h.010"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.500-4L4 9M4 13a8 8 0 0 0 14.500 4L20 15"/><path d="M4 4v5h5M20 20v-5h-5"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.500" r="3.500"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 13h6M9 17h6"/>',
  eye: '<path d="M2 12s3.500-7 10-7 10 7 10 7-3.500 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M3 3l18 18"/><path d="M10.600 5.100A10.500 10.500 0 0 1 12 5c6.500 0 10 7 10 7a17 17 0 0 1-3.300 4.200M6.200 6.300A17 17 0 0 0 2 12s3.500 7 10 7a10 10 0 0 0 4-.800"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  alert: '<path d="M12 4l9.500 16h-19z"/><path d="M12 10v4.500M12 17.500h.010"/>',
  database: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12v6c0 1.700 3.600 3 8 3s8-1.300 8-3v-6"/>',
  send: '<path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
};

/** Returns an inline <svg>. Decorative by default; pass a label to name it. */
function icon(name, { size = 20, label = '', cls = '' } = {}) {
  const body = ICONS[name] || '';
  const a11y = label ? `role="img" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true" focusable="false"';
  return `<svg class="icon ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${a11y}>${body}</svg>`;
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Dates and times are shown in ONE time zone everywhere (admin pages, emails,
// the CSV export): DISPLAY_TIMEZONE, by default US Mountain time, where SR&C's
// office staff work. Before v0.4 some screens used the server's own zone, so
// on a server running in UTC the list said "Dec 2" and the detail page
// "Dec 1" for the same moment.
//
// Two kinds of value arrive here:
//   - a date with no time (an entry date, a due date). PostgreSQL hands these
//     over as a Date at midnight in the SERVER's zone, and they must be shown
//     as that calendar day, untouched by any zone conversion;
//   - a moment in time (when something was submitted or approved), which is
//     converted to the display zone.
const TZ = config.displayTimeZone;
const asDate = (v) => (v instanceof Date ? v : new Date(v));
const isDateOnlyString = (v) => typeof v === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v);
// Midnight in the server's own zone, to the millisecond: a date-only column.
const isLocalMidnight = (d) => d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;

function fmtDate(value, { year = true } = {}) {
  if (!value) return '';
  const options = { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) };
  if (isDateOnlyString(value)) {
    const [y, m, d] = value.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', options);
  }
  const d = asDate(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', isLocalMidnight(d) ? options : { ...options, timeZone: TZ });
}

/**
 * A date as MM/DD/YYYY (v0.7), for the short "last updated" lines the team
 * asked for in that form. Same rule as fmtDate: a moment in time is shown as
 * its calendar day in the display time zone.
 */
function fmtDateNumeric(value) {
  const day = value ? localDay(value) : '';
  if (!day) return '';
  const [y, m, d] = day.split('-');
  return `${m}/${d}/${y}`;
}

function fmtDateTime(value) {
  if (!value) return '';
  return asDate(value).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TZ });
}

/**
 * The calendar day of a moment in the display time zone, as YYYY-MM-DD.
 * For file names and export columns, so they agree with what the screens show.
 */
function localDay(value = new Date()) {
  const d = asDate(value);
  if (Number.isNaN(d.getTime())) return '';
  if (isLocalMidnight(d) && value !== undefined && !(arguments.length === 0)) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  // en-CA formats as YYYY-MM-DD.
  return d.toLocaleDateString('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** Value for <input type="date">. */
function isoDate(value) {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  const d = asDate(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fmtNumber(value, digits = 0) {
  if (value === null || value === undefined || value === '') return '';
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

// Words that stay lower case inside a Title Case button, tab or menu label
// ("Assigned to Me", "Review and Send"). The first word is always capitalized.
const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);

/**
 * Title Case for a button label built from data (TXT-02): "Add " + a table's
 * singular name becomes "Add Partner Organization". Words already containing a
 * capital (SR&C, AI, CSV) are left alone.
 */
function titleCase(text) {
  return String(text === null || text === undefined ? '' : text)
    .split(' ')
    .map((word, i) => {
      if (!word || /[A-Z]/.test(word)) return word;
      if (i > 0 && SMALL_WORDS.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

function fmtMoney(value, currency = 'USD') {
  if (value === null || value === undefined || value === '') return '';
  const prefix = currency === 'SBD' ? 'SBD ' : '$';
  return prefix + Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 });
}

/** CSS class for a status pill, keyed by lookup code. */
const PILL = {
  new: 'pill-new', open: 'pill-new', editor: 'pill-new', submitted: 'pill-new',
  contacted: 'pill-contacted', field_staff: 'pill-contacted', under_review: 'pill-contacted',
  in_conversation: 'pill-talking',
  partner_donor: 'pill-success', approved: 'pill-success', published: 'pill-success', merged: 'pill-success', sent: 'pill-success', active: 'pill-success',
  closed: 'pill-closed', viewer: 'pill-closed', archived: 'pill-closed', inactive: 'pill-closed', declined: 'pill-closed',
  pending: 'pill-pending', draft: 'pill-pending',
  overdue: 'pill-danger', rejected: 'pill-danger', conflict: 'pill-danger', spam: 'pill-danger', failed: 'pill-danger',
  admin: 'pill-admin',
};
const pillClass = (code) => PILL[code] || 'pill-closed';

/**
 * "Village, Province" for a project or business (v0.7). A project may have no
 * village: joining the two by hand printed "null, Guadalcanal" in some places
 * and ", Guadalcanal" in others. Only the parts that exist are joined.
 */
function placeName(village, province) {
  return [village, province].map((part) => String(part === null || part === undefined ? '' : part).trim()).filter(Boolean).join(', ');
}

/** Builds a query string from an object, skipping empty values. */
function qs(params) {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') out.set(k, v);
  }
  const s = out.toString();
  return s ? `?${s}` : '';
}

// ---------------------------------------------------------------- forms
// The shared error pattern (views/partials/form-errors.ejs). `errors` is the
// { fieldName: message } object every form route builds.

//
// v0.6 made the pattern lighter: one short line at the top of the form and a
// very short message under each field. Routes still write one full sentence
// per problem ("Enter your email address."); the three functions below turn
// those sentences into the short forms, so no route had to change.

// A sentence that only says "this required field is empty". Sentences that
// describe a wrong value (a number, "valid", "from the list", a length) are
// left out on purpose: calling a filled-in field "Required" would mislead.
const MISSING = /^(Enter|Choose|Check|Select|Tick|Type|Add|Describe|Upload|Write|Pick|Give)\b/;
const NOT_MISSING = /valid|\d|from the list|for example|that can|using|as a |as plain text|both|a few|characters|on or after|real /i;
const isMissing = (message) => MISSING.test(message) && !NOT_MISSING.test(message);

/** A few words for under the field: "Required", or the start of the sentence. */
function shortError(message) {
  const text = String(message || '').trim();
  if (isMissing(text)) return 'Required';
  // The first clause says what is wrong; the rest is advice the hint or the top line carries.
  const clause = text.split(/[.:;(]|, | - /)[0].trim();
  return clause.length >= 8 ? clause : text.replace(/\.$/, '');
}

/**
 * The one line at the top of a form with problems ('' when there are none):
 *   every problem is an empty required field -> "Please fill out all required fields."
 *   exactly one problem                      -> that problem, as the route wrote it
 *   anything else                            -> "Please fix the fields marked in red."
 */
function errorLine(errors) {
  const messages = Object.values(errors || {}).filter(Boolean).map(String);
  if (!messages.length) return '';
  if (messages.length === 1) return messages[0];
  if (messages.every(isMissing)) return 'Please fill out all required fields.';
  return 'Please fix the fields marked in red.';
}

/**
 * The short message under one field, tied to it by id. Empty when the field
 * is fine. The full sentence is kept in a title, for anyone who wants more
 * than the few words (and it is the top line when it is the only problem).
 */
function fieldError(errors, name, prefix = '') {
  if (!errors || !errors[name]) return '';
  return `<span class="field-error" id="${prefix}${name}-error" title="${escapeHtml(errors[name])}">${escapeHtml(shortError(errors[name]))}</span>`;
}

/**
 * Attributes for one input: aria-invalid when it has an error, and
 * aria-describedby naming its error and (when hint is true) its hint,
 * whose id must be "<name>-hint".
 */
function fieldAria(errors, name, { hint = false, prefix = '' } = {}) {
  const bad = Boolean(errors && errors[name]);
  const ids = [hint ? `${prefix}${name}-hint` : '', bad ? `${prefix}${name}-error` : ''].filter(Boolean).join(' ');
  return `${bad ? 'aria-invalid="true" ' : ''}${ids ? `aria-describedby="${ids}"` : ''}`.trim();
}

/**
 * The "show password" eye button for one password input (v0.6). Put the input
 * and this button inside <div class="password-field">, and load
 * /js/password-toggle.js on the page. It starts hidden: the script shows it,
 * so without JavaScript there is no button that does nothing.
 * Both icons are in the button; CSS shows the one that fits aria-pressed.
 */
function passwordToggle(inputId) {
  return `<button type="button" class="password-toggle" hidden data-password-toggle aria-controls="${escapeHtml(inputId)}" aria-pressed="false" aria-label="Show password" title="Show password">${icon('eye', { size: 22, cls: 'when-hidden' })}${icon('eye-off', { size: 22, cls: 'when-shown' })}</button>`;
}

/** Page title with "Error: " in front when the form has problems. */
function errorTitle(title, errors) {
  return errors && Object.keys(errors).length ? `Error: ${title}` : title;
}

/** Hidden field that makes a form count once, however often it is sent (src/services/submit-once.js). */
function onceField() {
  return `<input type="hidden" name="_once" value="${submitOnce.issue()}">`;
}

/** Hidden field carrying the version of the record being edited (src/services/stale.js). */
function versionField(row) {
  return `<input type="hidden" name="_version" value="${escapeHtml(stale.versionOf(row))}">`;
}

module.exports = { icon, escapeHtml, fmtDate, fmtDateNumeric, fmtDateTime, localDay, isoDate, fmtNumber, titleCase, fmtMoney, pillClass, placeName, qs, fieldError, fieldAria, errorTitle, errorLine, shortError, passwordToggle, onceField, versionField };
