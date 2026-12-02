// Donor Newsletter (called "Donor updates" before v0.2; the tables keep the
// old name): a period's approved field results turned into a draft
// newsletter that staff edit, approve and send.
//
// The rule that shapes this file: SQL calculates every figure, never the AI.
//   1. Figures are computed from approved entries and saved in
//      cms.update_figure, with the entries behind each one in
//      cms.update_figure_entry (so every number can be traced).
//   2. The AI only sees figure LABELS as placeholders (F1, F2 ...) and
//      stories with people's names removed. It writes {{F1}} where a number
//      belongs.
//   3. This code swaps each placeholder for the saved number when the text
//      is shown or emailed, and flags any number the AI (or a person) typed
//      by hand.

const crypto = require('node:crypto');
const config = require('../config');
const knex = require('../db/knex');
const ai = require('../ai');
const email = require('../email');
const { render: renderEmail } = require('../email/render');
const markdown = require('./markdown');
const { fmtNumber, fmtDate, escapeHtml } = require('../view-helpers');

// Private-use characters stand in for placeholders while Markdown is
// rendered, so the number check below cannot mistake them for typed digits.
const OPEN = '';
const CLOSE = '';
const INDEX_BASE = 0xe100;

const PLACEHOLDER = /\{\{\s*F(\d+)\s*\}\}/g;

// What replaces a placeholder in the text: the number alone. The writer
// adds the unit in words ("{{F8}} Solomon dollars").
function formatValue(figure) {
  return fmtNumber(Number(figure.value));
}

/** The number with its unit, for the figures table. */
function displayValue(figure) {
  const number = formatValue(figure);
  if (figure.unit === 'SBD') return `SBD ${number}`;
  if (figure.unit === 'USD') return `US$${number}`;
  return number;
}

const figureKey = (figure) => `F${figure.sort_order}`;

// ---------------------------------------------------------------- figures
/**
 * Calculates the starting figure set for a period from approved entries only.
 * Returns [{ label, value, unit, entryIds }] in display order.
 */
async function computeFigures(start, end) {
  const entries = await knex('v_approved_entry').whereBetween('entry_date', [start, end]).select('id', 'entry_date', 'entry_type', 'project_id', 'project_type', 'pillar_id', 'pillar_name', 'people_served', 'employees', 'monthly_revenue');
  const pillars = await knex('pillar').orderBy('sort_order').select('id', 'name');
  const figures = [];
  const add = (label, value, unit, rows) => figures.push({ label, value: Number(value) || 0, unit, entryIds: rows.map((r) => r.id) });
  const sum = (rows, field) => rows.reduce((total, r) => total + Number(r[field] || 0), 0);

  const served = entries.filter((e) => e.people_served !== null);
  add('People served, total', sum(served, 'people_served'), 'people', served);
  for (const pillar of pillars) {
    const rows = served.filter((e) => e.pillar_id === pillar.id);
    add(`People served, ${pillar.name}`, sum(rows, 'people_served'), 'people', rows);
  }

  const visits = entries.filter((e) => e.entry_type === 'visit');
  add('Field visits', visits.length, 'visits', visits);

  const metrics = entries.filter((e) => e.entry_type === 'business_metrics');
  const active = await knex('project as p').join('project_type as t', 't.id', 'p.project_type_id').where({ 'p.is_active': true, 't.code': 'business' }).count('* as n').first();
  add('Active SR&C businesses', active.n, 'businesses', metrics);

  // People employed: each business's latest approved report in the period.
  const latest = {};
  for (const e of metrics) {
    const seen = latest[e.project_id];
    if (!seen || new Date(e.entry_date) > new Date(seen.entry_date)) latest[e.project_id] = e;
  }
  const latestRows = Object.values(latest);
  add('People employed by SR&C businesses', sum(latestRows, 'employees'), 'people', latestRows);

  const revenue = sum(metrics, 'monthly_revenue');
  add('Total business revenue', revenue, 'SBD', metrics);
  // US dollars use the last rate saved from the exchange-rate API. If no
  // rate has been saved yet the figure is left out rather than guessed.
  const rate = await knex('exchange_rate').where({ base_currency: 'SBD', quote_currency: 'USD' }).orderBy('rate_date', 'desc').first();
  if (rate) add('Total business revenue in US dollars (latest saved exchange rate)', Math.round(revenue * Number(rate.rate)), 'USD', metrics);

  const stories = await knex('story').whereNotNull('published_at').whereNull('archived_at').whereRaw('published_at::date between ? and ?', [start, end]).select('source_entry_id as id');
  add('New stories published', stories.length, 'stories', stories);

  return figures;
}

// ---------------------------------------------------------------- stories for the AI
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replaces every recorded person's name (whole name and each part of 3+ letters) in a text. */
function removeNames(text, people) {
  let out = String(text || '');
  const names = [];
  for (const p of people) {
    for (const full of [p.full_name, p.guardian_name]) {
      if (!full) continue;
      names.push(full.trim());
      full.split(/\s+/).filter((part) => part.replace(/[^\p{L}]/gu, '').length >= 3).forEach((part) => names.push(part));
    }
  }
  // Longest first, so a full name is replaced before its parts.
  names.sort((a, b) => b.length - a.length);
  for (const name of names) out = out.replace(new RegExp(`(?<![\\p{L}])${escapeRegExp(name)}(?![\\p{L}])`, 'giu'), 'a community member');
  return out.replace(/(a community member)(\s+a community member)+/gi, '$1');
}

/** The period's published stories, with every person's name removed. */
async function storiesForAi(start, end) {
  const stories = await knex('v_public_story').whereRaw('published_at::date between ? and ?', [start, end]).orderBy('published_at').select('title', 'body', 'source_entry_id');
  const out = [];
  for (const story of stories) {
    const people = await knex('entry_person').where({ entry_id: story.source_entry_id }).select('full_name', 'guardian_name');
    out.push({ title: removeNames(story.title, people), body: removeNames(markdown.excerpt(story.body, 1200), people) });
  }
  return out;
}

function periodLabel(update) {
  return `${fmtDate(update.period_start)} to ${fmtDate(update.period_end)}`;
}

/** Asks the AI for a draft. Returns { ok, text, callId }; never throws. */
async function draftWithAi(update, figures, userId) {
  const stories = await storiesForAi(update.period_start, update.period_end);
  // Labels and units only: the AI never receives a value, a name or a photo.
  // Team decision (v0.2): a figure that is zero is left out of the draft
  // ("0 field visits" reads badly and tells donors nothing). The AI is only
  // told about the figures that have something to report. Zero figures stay
  // in the list beside the editor, so staff can still add one by hand.
  const worthSaying = figures.filter((f) => Number(f.value) !== 0);
  const result = await ai.donorUpdate({ periodLabel: periodLabel(update), figures: worthSaying.map((f) => ({ key: figureKey(f), label: f.label, unit: f.unit })), stories }, userId);
  return { ok: result.ok, text: result.ok ? result.data.text : '', callId: result.callId || null };
}

/**
 * Creates an update: saves the figures and their source entries, then asks
 * the AI for a draft. If the AI is unavailable the update is still created
 * with an empty text for staff to write in.
 */
async function create({ title, start, end }, userId) {
  const computed = await computeFigures(start, end);
  const update = await knex.transaction(async (trx) => {
    const [row] = await trx('donor_update').insert({ title, period_start: start, period_end: end, body: '', status: 'draft', created_by: userId }).returning('*');
    for (let i = 0; i < computed.length; i += 1) {
      const f = computed[i];
      const [figure] = await trx('update_figure').insert({ donor_update_id: row.id, label: f.label.slice(0, 100), value: f.value, unit: f.unit, sort_order: i + 1 }).returning('id');
      const ids = [...new Set(f.entryIds)];
      if (ids.length) await trx.batchInsert('update_figure_entry', ids.map((entry_id) => ({ figure_id: figure.id, entry_id })), 100);
    }
    return row;
  });
  const figures = await figuresFor(update.id);
  const draft = await draftWithAi(update, figures, userId);
  await knex('donor_update').where({ id: update.id }).update({ body: draft.text, ai_call_id: draft.callId });
  return { id: update.id, aiOk: draft.ok };
}

function figuresFor(updateId) {
  return knex('update_figure as f')
    .where({ donor_update_id: updateId })
    .orderBy('sort_order')
    .select('f.*', knex.raw('(select count(*)::int from update_figure_entry e where e.figure_id = f.id) as entry_count'));
}

// ---------------------------------------------------------------- typed numbers and dates
// A number typed by hand (by the AI or a person) did not come from the data,
// so it is flagged for a person to check. Dates are not figures and are never
// flagged (v0.3): a newsletter is full of them ("results up to December 1,
// 2026") and flagging them taught people to ignore the warning.
//
// How it works: find every date in the text first, then flag only the digits
// that are not inside one of those dates.
//
//   Not flagged (dates)                    Still flagged (typed figures)
//   December 1, 2026    Dec 1              about 40 families
//   1 December 2026     1st of December    1,250 people
//   November 2026       Nov. 2026          3 water tanks
//   Nov 1 to Nov 30     November 1-30      SBD 12,500.50
//   1 to 30 November    12/01/2026         40%
//   2026-12-01          2026               20261 (not a year)
//   Q3 2026
//
// TODO: a bare number from 1900 to 2099 is always read as a year, so "2026
// families" would not be flagged. The team accepted "a year is fine"; revisit
// if that turns out to hide real mistakes.
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DAY = '(?:3[01]|[12]\\d|0?[1-9])(?:st|nd|rd|th)?';
const YEAR = '(?:19|20)\\d\\d';
const TO = '\\s*(?:to|through|until|and|-|\u2013|\u2014)\\s*'; // "to", a hyphen or a dash between two days

// Longest forms first, so "December 1, 2026" is taken whole before "December 1".
const DATE_PATTERNS = [
  `\\b${MONTH}\\s+${DAY}${TO}${DAY}(?:,?\\s+${YEAR})?\\b`, // November 1-30, 2026    Nov 1 to 30
  `\\b${MONTH}\\s+${DAY}(?:,?\\s+${YEAR})?\\b`, //            December 1, 2026       Dec 1
  `\\b${DAY}${TO}${DAY}\\s+(?:of\\s+)?${MONTH}(?:,?\\s+${YEAR})?`, // 1 to 30 November 2026
  `\\b${DAY}\\s+(?:of\\s+)?${MONTH}(?:,?\\s+${YEAR})?`, //    1 December 2026        1st of December
  `\\b${MONTH},?\\s+${YEAR}\\b`, //                           November 2026
  `\\b${YEAR}-\\d{2}-\\d{2}\\b`, //                           2026-12-01
  `\\b\\d{1,2}[/.]\\d{1,2}[/.](?:\\d{4}|\\d{2})\\b`, //       12/01/2026             1.12.26
  `\\bQ[1-4]\\s+${YEAR}\\b`, //                               Q3 2026
  `(?<![\\d.,])${YEAR}(?![\\d]|[.,]\\d)`, //                  2026 (a year standing alone)
];
const DATE = new RegExp(DATE_PATTERNS.join('|'), 'gi');
const DIGITS = /\d[\d,.]*\d|\d/g;

/**
 * Calls onNumber(digits) for each typed number in a piece of prose that is
 * not part of a date, and returns the prose with each of those numbers
 * replaced by what onNumber returned (or unchanged when it returns nothing).
 * Dates are left exactly as written.
 */
function replaceTypedNumbers(prose, onNumber) {
  const text = String(prose || '');
  let out = '';
  let from = 0;
  const outside = (piece) => piece.replace(DIGITS, (digits) => {
    const replacement = onNumber(digits);
    return replacement === undefined ? digits : replacement;
  });
  for (const match of text.matchAll(DATE)) {
    out += outside(text.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }
  return out + outside(text.slice(from));
}

/** The typed numbers in a piece of prose, dates left out. */
function typedNumbers(prose) {
  const found = [];
  replaceTypedNumbers(prose, (digits) => { found.push(digits); });
  return found;
}

// ---------------------------------------------------------------- checking and rendering
/**
 * Finds what needs a person's attention in the text:
 *   unknown    placeholders with no matching figure, for example {{F99}}
 *   rawNumbers numbers typed outside a placeholder (dates are not counted)
 */
function check(body, figures) {
  const keys = new Set(figures.map(figureKey));
  const unknown = [];
  const stripped = String(body || '').replace(PLACEHOLDER, (match, n) => {
    if (!keys.has(`F${Number(n)}`)) unknown.push(`{{F${n}}}`);
    return ' ';
  });
  // Web addresses in Markdown links are not prose, so their digits are ignored.
  const prose = stripped.replace(/\]\([^)]*\)/g, ']');
  return { unknown: [...new Set(unknown)], rawNumbers: [...new Set(typedNumbers(prose))] };
}

/**
 * Markdown with placeholders to HTML for the admin preview. Each placeholder
 * becomes its saved number, linked to the page listing its source entries.
 * Typed numbers and unknown placeholders are highlighted.
 */
function renderAdmin(update, figures) {
  const byKey = new Map(figures.map((f) => [figureKey(f), f]));
  const marked = String(update.body || '').replace(PLACEHOLDER, (match, n) => {
    const key = `F${Number(n)}`;
    return byKey.has(key) ? `${OPEN}${String.fromCharCode(INDEX_BASE + Number(n))}${CLOSE}` : `${OPEN}?${match.replace(/[{}]/g, '')}${CLOSE}`;
  });
  const html = markdown.render(marked);
  // Work on the text between tags only, so attributes are never touched.
  return html
    .split(/(<[^>]+>)/)
    .map((part) => {
      if (part.startsWith('<')) return part;
      // Split again into placeholder markers and ordinary prose, so only
      // prose is searched for typed numbers.
      return part
        .split(new RegExp(`(${OPEN}[^${CLOSE}]*${CLOSE})`))
        .map((piece) => {
          if (!piece.startsWith(OPEN)) {
            return replaceTypedNumbers(piece, (digits) => `<mark class="raw-number" title="Typed number, not from the data">${digits}</mark>`);
          }
          const inner = piece.slice(1, -1);
          if (inner.startsWith('?')) return `<mark class="raw-number" title="No such figure">{{${escapeHtml(inner.slice(1).trim())}}}</mark>`;
          const figure = byKey.get(`F${inner.charCodeAt(0) - INDEX_BASE}`);
          return `<a class="figure-link" href="/admin/updates/${update.id}/figures/${figure.id}" title="${escapeHtml(figure.label)}: see source entries">${escapeHtml(formatValue(figure))}</a>`;
        })
        .join('');
    })
    .join('');
}

/** The text with every placeholder replaced by its plain number (still Markdown). */
function fillPlaceholders(body, figures) {
  const byKey = new Map(figures.map((f) => [figureKey(f), f]));
  return String(body || '').replace(PLACEHOLDER, (match, n) => {
    const figure = byKey.get(`F${Number(n)}`);
    return figure ? formatValue(figure) : match;
  });
}

/** Readable plain text for the email body (the email module sends text). */
function toPlainText(markdownText) {
  return String(markdownText || '')
    .replace(/\r/g, '')
    .replace(/^#{1,6}\s*(.+)$/gm, (m, heading) => heading.toUpperCase())
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/gm, '$1$2')
    .replace(/^\s*[*+]\s+/gm, '- ')
    .replace(/^>\s?/gm, '')
    .replace(/`/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------- sending
// Signed with the server secret, so the link needs no stored token and
// cannot be guessed for another contact.
function unsubscribeToken(contactId) {
  return crypto.createHmac('sha256', config.sessionSecret).update(`unsubscribe:${contactId}`).digest('hex').slice(0, 40);
}

function unsubscribeUrl(contactId) {
  return `${config.appBaseUrl}/unsubscribe/${contactId}/${unsubscribeToken(contactId)}`;
}

function validUnsubscribe(contactId, token) {
  const expected = unsubscribeToken(contactId);
  return typeof token === 'string' && token.length === expected.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

/** Contacts who opted in to updates and are neither archived nor erased. */
function recipients() {
  return knex('contact').whereNotNull('newsletter_opt_in_at').whereNull('archived_at').whereNull('erased_at').orderBy('id').select('id', 'first_name', 'last_name', 'email');
}

/**
 * Sends the update to one address. contactId is null for "Send test to me".
 *
 * The newsletter text carries its own greeting and sign-off, so the email
 * adds only the branded layout and, in the footer, the unsubscribe link.
 *
 * Two extra headers go with it. Gmail, Yahoo and Outlook use them to show
 * their own "Unsubscribe" button beside the sender's name, and expect them
 * from anyone who sends newsletters:
 *   List-Unsubscribe       where to unsubscribe
 *   List-Unsubscribe-Post  says that address accepts a one-click POST
 *                          (handled in src/routes/public/updates.js)
 */
async function sendOne(update, figures, { to, contactId = null, sentBy, test = false }) {
  // A test send has no subscriber, so its link points nowhere real.
  const unsubscribe = contactId ? unsubscribeUrl(contactId) : `${config.appBaseUrl}/unsubscribe/0/test-link`;
  const message = await renderEmail('donor_update', { title: update.title, body: fillPlaceholders(update.body, figures), test, unsubscribeUrl: unsubscribe });
  return email.send({
    to,
    ...message,
    contactId,
    sentByUserId: sentBy,
    headers: [
      { name: 'List-Unsubscribe', value: `<${unsubscribe}>` },
      { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
    ],
  });
}

module.exports = {
  computeFigures,
  storiesForAi,
  removeNames,
  create,
  draftWithAi,
  figuresFor,
  figureKey,
  formatValue,
  displayValue,
  periodLabel,
  check,
  renderAdmin,
  fillPlaceholders,
  toPlainText,
  recipients,
  sendOne,
  unsubscribeUrl,
  validUnsubscribe,
};
