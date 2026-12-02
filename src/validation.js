// Shared input checks (v0.4, Phase 4). Every route that reads something a
// person typed, an id from the address, or a field from the phone uses these,
// so the same input is judged the same way everywhere.
//
// Rules they enforce (from the deep test, findings ERR-01 to ERR-07):
//   - text never contains null or other control characters;
//   - text over its limit is REFUSED with a message that names the limit,
//     never silently cut;
//   - a line break counts as one character, whatever the browser sent;
//   - where a string is expected, an array or object is an error;
//   - ids and numbers are plain digits inside the range the database column
//     can hold: no hexadecimal ("0x10"), no exponent ("1e3"), no booleans;
//   - dates are real calendar dates inside a sensible range;
//   - an email address is one that could really receive mail.
//
// Most functions return { value, error }: `error` is a sentence for the
// person (or null), `value` is the cleaned value. The id helpers return the
// number or null, because a bad id is simply "not found".

const INT_MAX = 2147483647; // PostgreSQL integer
const SMALLINT_MAX = 32767;

// Characters that must never reach the database or a page: the null
// character (PostgreSQL refuses it) and other invisible control characters.
// Tab and line feed are kept; carriage returns are folded into line feeds.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Removes control characters and normalizes line breaks. Non-strings become ''. */
function stripControl(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').replace(CONTROL, '');
}

/** Length as a person counts it: one per visible character, one per line break. */
const length = (value) => Array.from(value).length;

/**
 * One text field.
 *   max        longest allowed length (required)
 *   required   true to refuse an empty value
 *   label      what to call the field in messages, e.g. "the note"
 *   multiline  false (default) turns line breaks into spaces
 * Returns { value, error }.
 */
function text(input, { max, required = false, label = 'this field', multiline = false } = {}) {
  if (input === undefined || input === null) input = '';
  // express.urlencoded turns a[]=1 and a[b]=1 into arrays and objects.
  if (typeof input !== 'string') return { value: '', error: `Enter ${label} as plain text.` };
  let value = stripControl(input);
  if (!multiline) value = value.replace(/\s*\n\s*/g, ' ');
  value = value.trim();
  if (required && value === '') return { value, error: `Enter ${label}.` };
  if (max && length(value) > max) return { value, error: `Keep ${label} under ${max.toLocaleString('en-US')} characters (it has ${length(value).toLocaleString('en-US')}).` };
  return { value, error: null };
}

/**
 * An id from an address, a query string or a form: plain digits, no leading
 * zero, at least 1 and within the column's range. Anything else is null.
 */
function toId(input, { max = INT_MAX } = {}) {
  if (typeof input === 'number') input = Number.isInteger(input) ? String(input) : '';
  if (typeof input !== 'string' || !/^[1-9][0-9]{0,9}$/.test(input)) return null;
  const n = Number(input);
  return n <= max ? n : null;
}

/** As toId, for smallint keys (lookup tables). */
const toSmallId = (input) => toId(input, { max: SMALLINT_MAX });

/**
 * A list of ids from checkboxes or a multi-select (one value, or several).
 * Repeats are removed. Returns { value: [ids], error } and refuses the whole
 * list if any item is not a valid id.
 */
function idList(input, { max = INT_MAX, label = 'this choice' } = {}) {
  if (input === undefined || input === null || input === '') return { value: [], error: null };
  const items = Array.isArray(input) ? input : [input];
  const ids = [];
  for (const item of items) {
    const id = toId(item, { max });
    if (id === null) return { value: [], error: `Choose ${label} from the list.` };
    if (!ids.includes(id)) ids.push(id);
  }
  return { value: ids, error: null };
}

/**
 * A whole number or a decimal.
 *   min, max   allowed range (inclusive)
 *   decimals   0 (default) for whole numbers, otherwise digits allowed after the point
 *   required   true to refuse an empty value
 * Returns { value: number or null, error }.
 */
function number(input, { min = 0, max = INT_MAX, decimals = 0, required = false, label = 'a number' } = {}) {
  if (typeof input === 'number' && Number.isFinite(input)) input = String(input);
  if (input === undefined || input === null) input = '';
  if (typeof input !== 'string') return { value: null, error: `Enter ${label} using digits only.` };
  const raw = input.trim();
  if (raw === '') return required ? { value: null, error: `Enter ${label}.` } : { value: null, error: null };
  const pattern = decimals > 0 ? new RegExp(`^-?[0-9]{1,15}(\\.[0-9]{1,${decimals}})?$`) : /^-?[0-9]{1,15}$/;
  if (!pattern.test(raw)) return { value: null, error: decimals > 0 ? `Enter ${label} using digits, with at most ${decimals} after the point.` : `Enter ${label} as a whole number using digits only.` };
  const value = Number(raw);
  if (value < min) return { value: null, error: `${cap(label)} cannot be less than ${min.toLocaleString('en-US')}.` };
  if (value > max) return { value: null, error: `${cap(label)} cannot be more than ${max.toLocaleString('en-US')}.` };
  return { value, error: null };
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Latitude and longitude, which only make sense together.
 * Returns { value: { latitude, longitude } or null, error }.
 */
function coordinates(latInput, lngInput) {
  const blank = (v) => v === undefined || v === null || String(v).trim() === '';
  if (blank(latInput) && blank(lngInput)) return { value: null, error: null };
  if (blank(latInput) || blank(lngInput)) return { value: null, error: 'Enter both the latitude and the longitude, or leave both empty.' };
  const lat = number(latInput, { min: -90, max: 90, decimals: 7, label: 'the latitude' });
  if (lat.error) return { value: null, error: lat.error };
  const lng = number(lngInput, { min: -180, max: 180, decimals: 7, label: 'the longitude' });
  if (lng.error) return { value: null, error: lng.error };
  return { value: { latitude: lat.value, longitude: lng.value }, error: null };
}

/**
 * A calendar date typed or picked as YYYY-MM-DD.
 *   min, max   'YYYY-MM-DD' bounds (inclusive); default 1900-01-01 to 2100-12-31
 * Returns { value: 'YYYY-MM-DD' or null, error }. 2026-02-30 is refused:
 * JavaScript would quietly turn it into March 2, and PostgreSQL would crash.
 */
function date(input, { min = '1900-01-01', max = '2100-12-31', required = false, label = 'the date' } = {}) {
  if (input === undefined || input === null) input = '';
  if (typeof input !== 'string') return { value: null, error: `Enter ${label} as a date.` };
  const raw = input.trim();
  if (raw === '') return required ? { value: null, error: `Enter ${label}.` } : { value: null, error: null };
  const m = raw.match(/^([0-9]{4})-([0-9]{2})-([0-9]{2})$/);
  if (!m) return { value: null, error: `Enter ${label} as a real date, for example 2026-12-04.` };
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return { value: null, error: `${cap(label)} must be a real date (${raw} does not exist).` };
  if (raw < min) return { value: null, error: `${cap(label)} cannot be before ${min}.` };
  if (raw > max) return { value: null, error: `${cap(label)} cannot be after ${max}.` };
  return { value: raw, error: null };
}

/** 'YYYY-MM-DD' for today plus a number of days (UTC), for date ranges. */
function dayFromNow(days = 0) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

/**
 * A date and time sent by a program (the field app sends ISO strings).
 * Returns { value: Date or null, error }. Bounds are Date objects.
 */
function timestamp(input, { min = new Date('2020-01-01T00:00:00Z'), max = new Date(Date.now() + 36 * 3600 * 1000), required = false, label = 'the time' } = {}) {
  if (input === undefined || input === null || input === '') return required ? { value: null, error: `Enter ${label}.` } : { value: null, error: null };
  if (typeof input !== 'string' || input.length > 40 || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}/.test(input)) return { value: null, error: `${cap(label)} is not a valid time.` };
  const value = new Date(input);
  if (Number.isNaN(value.getTime())) return { value: null, error: `${cap(label)} is not a valid time.` };
  if (value < min || value > max) return { value: null, error: `${cap(label)} is outside the allowed range.` };
  return { value, error: null };
}

// One email rule for the whole app. Deliberately stricter than "has an @":
// each address typed here is one SR&C will try to write to.
//   local part: letters, digits and . _ % + - ; no leading, trailing or double dot
//   domain: labels of letters, digits and hyphens (no leading or trailing
//           hyphen), at least one dot, a top-level part of 2+ letters
// Not accepted: angle brackets, quotes, spaces, commas, IP addresses.
const EMAIL_LOCAL = /^[A-Za-z0-9_%+-]+(\.[A-Za-z0-9_%+-]+)*$/;
const EMAIL_LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/;

function isEmail(input) {
  if (typeof input !== 'string' || input.length > 254 || input !== input.trim()) return false;
  const at = input.lastIndexOf('@');
  if (at < 1 || input.indexOf('@') !== at) return false;
  const local = input.slice(0, at);
  const domain = input.slice(at + 1);
  if (local.length > 64 || !EMAIL_LOCAL.test(local)) return false;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => l.length <= 63 && EMAIL_LABEL.test(l))) return false;
  return /^[A-Za-z]{2,}$/.test(labels[labels.length - 1]);
}

/** An email field. Returns { value (trimmed, lower case), error }. */
function email(input, { required = true, label = 'an email address' } = {}) {
  if (input === undefined || input === null) input = '';
  if (typeof input !== 'string') return { value: '', error: `Enter ${label}, for example name@example.org.` };
  const value = stripControl(input).trim().toLowerCase();
  if (value === '') return required ? { value, error: `Enter ${label}.` } : { value, error: null };
  if (value.length > 254) return { value, error: 'That email address is too long (254 characters at most).' };
  if (!isEmail(value)) return { value, error: `Enter ${label} that can receive mail, for example name@example.org.` };
  return { value, error: null };
}

/** True for values a checkbox or flag may send as "yes". Arrays and objects are never yes. */
const isChecked = (input) => typeof input === 'string' && ['yes', 'on', 'true', '1'].includes(input);

/** True when a field that should be empty (a honeypot) holds anything at all, in any shape. */
const isFilled = (input) => !(input === undefined || input === null || input === '');

// ---------------------------------------------------------------- database errors
// PostgreSQL error codes that mean "the input was wrong", not "the app broke".
// Used by the error handler in app.js as a last line of defence, and by
// routes that want to answer a duplicate with a field message.
const BAD_INPUT_CODES = new Set([
  '22P02', // invalid text representation (e.g. "abc" for an integer)
  '22003', // numeric value out of range
  '22007', // invalid date or time format
  '22008', // date or time out of range
  '22021', // invalid byte sequence (null character)
  '22001', // value too long for column
  '23502', // not-null violation
  '23503', // foreign key violation (an id that does not exist)
  '23514', // check constraint violation
]);

/** True when a database error was caused by bad input. */
const isBadInputError = (err) => Boolean(err && BAD_INPUT_CODES.has(err.code));

/** The constraint name when the error is a duplicate (unique violation), else null. */
const uniqueViolation = (err) => (err && err.code === '23505' ? err.constraint || 'unique' : null);

/**
 * Runs `work`, and if it fails because of a duplicate on one of the named
 * constraints, returns { duplicate: constraintName } instead of throwing.
 *   const result = await onDuplicate(() => knex('contact').insert(row), ['contact_email_lower_uq']);
 *   if (result.duplicate) errors.email = 'Another contact already has this email address.';
 */
async function onDuplicate(work, constraints = null) {
  try {
    return { value: await work(), duplicate: null };
  } catch (err) {
    const name = uniqueViolation(err);
    if (name && (!constraints || constraints.includes(name))) return { value: null, duplicate: name };
    throw err;
  }
}

/**
 * A web address name ("slug") from a title. Names with no Latin letters or
 * digits get a fallback, so a project called "日本語" can still be saved.
 */
function slugify(input, fallback = 'item') {
  const base = String(input || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  // A slug made only of digits could be mistaken for an id in an address.
  if (base === '' || /^[0-9]+$/.test(base)) return `${fallback}${base ? `-${base}` : `-${Date.now().toString(36)}`}`;
  return base;
}

module.exports = {
  INT_MAX,
  SMALLINT_MAX,
  stripControl,
  length,
  text,
  toId,
  toSmallId,
  idList,
  number,
  coordinates,
  date,
  dayFromNow,
  timestamp,
  isEmail,
  email,
  isChecked,
  isFilled,
  isBadInputError,
  uniqueViolation,
  onDuplicate,
  slugify,
};
