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
//   4. (v0.4, ENT-01) The saved figures are compared with a fresh
//      calculation every time the newsletter is opened, approved or sent.
//      If an entry was rejected or edited in the meantime the numbers
//      differ, and the newsletter cannot be approved or sent until someone
//      presses "Refresh figures".
//   5. (v0.4, ENT-09) Sending makes one queued email per subscriber first,
//      then works through them, so an interrupted send can be continued and
//      nobody is emailed twice or forgotten.

const crypto = require('node:crypto');
const config = require('../config');
const knex = require('../db/knex');
const ai = require('../ai');
const audit = require('./audit');
const email = require('../email');
const { render: renderEmail } = require('../email/render');
const markdown = require('./markdown');
const { fmtNumber, fmtDate, escapeHtml } = require('../view-helpers');

// Private-use characters stand in for placeholders while Markdown is
// rendered, so the number check below cannot mistake them for typed digits.
// A newsletter text can never contain these characters itself: they are
// removed when it is saved and again before it is rendered (a pasted one
// used to crash the page, ERR-04).
const OPEN = '';
const CLOSE = '';
const PRIVATE_USE = /[-]/g;
const MARKER = new RegExp(`(${OPEN}[0-9]+${CLOSE})`);
const MARKER_ALL = new RegExp(`${OPEN}[0-9]*${CLOSE}?|${CLOSE}`, 'g');

/** The newsletter text as it may be saved: no characters this file uses as internal markers. */
const cleanBody = (text) => String(text || '').replace(PRIVATE_USE, '');

// Everything in the text that looks like a placeholder, valid or not
// (ENT-06). Tried in this order at each position:
//   {{F12}}      a well-formed placeholder (group 1 = the number)
//   {{ ... }}    anything else in double braces: {{f1}}, {{F}}, {{total}}, {{F 3}}
//   {F2}         single braces around an F number
//   {{  or  }}   braces left open or closed on their own
// Only the first form, with the number of a figure this newsletter has, is
// valid. Every other match would be emailed exactly as typed, so it blocks
// approval and is highlighted.
const TOKEN = /\{\{\s*F(\d+)\s*\}\}|\{\{[^{}\n]*\}\}|\{\s*[Ff]\s*\d+\s*\}|\{\{|\}\}/g;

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
// Labels are how a saved figure is matched with a fresh calculation, so they
// must stay stable. When a label is reworded, the old wording goes here and
// "Refresh figures" renames the saved figure instead of dropping it.
const BUSINESSES_LABEL = 'Active SR&C businesses (as of today)';
const RENAMED = { 'Active SR&C businesses': BUSINESSES_LABEL };
const currentLabel = (label) => RENAMED[label] || label;

/**
 * Calculates the figure set for a period from approved entries only.
 *   rateAsOf  use the exchange rate that was the latest at this moment (a
 *             newsletter's creation time), so the US dollar figure does not
 *             drift every day a new rate is saved
 * Returns [{ label, value, unit, entryIds }] in display order.
 */
async function computeFigures(start, end, { rateAsOf = null, db = knex } = {}) {
  const entries = await db('v_approved_entry').whereBetween('entry_date', [start, end]).select('id', 'entry_date', 'entry_type', 'project_id', 'project_type', 'pillar_id', 'pillar_name', 'people_served', 'employees', 'monthly_revenue');
  const pillars = await db('pillar').orderBy('sort_order').select('id', 'name');
  const figures = [];
  const add = (label, value, unit, rows) => figures.push({ label: label.slice(0, 100), value: Number(value) || 0, unit, entryIds: [...new Set(rows.map((r) => r.id))] });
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
  // Today's number of active businesses. It is NOT calculated from the
  // period's entries, so it has no source entries and its label says
  // "as of today" (ENT-08). Like every figure it is re-checked before
  // approving and sending.
  const active = await db('project as p').join('project_type as t', 't.id', 'p.project_type_id').where({ 'p.is_active': true, 't.code': 'business' }).count('* as n').first();
  add(BUSINESSES_LABEL, active.n, 'businesses', []);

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
  const rateQuery = db('exchange_rate').where({ base_currency: 'SBD', quote_currency: 'USD' }).orderBy('rate_date', 'desc');
  if (rateAsOf) rateQuery.where('fetched_at', '<=', rateAsOf);
  const rate = await rateQuery.first();
  if (rate) add('Total business revenue in US dollars (latest saved exchange rate)', Math.round(revenue * Number(rate.rate)), 'USD', metrics);

  // Only stories a visitor can read right now: published, not archived, the
  // entry still approved and consent complete (ENT-08). A story hidden by a
  // withdrawn consent is not "published" in any sense a donor would mean.
  const stories = await db('v_public_story').whereRaw('published_at::date between ? and ?', [start, end]).select('source_entry_id as id');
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
  return { ok: result.ok, text: result.ok ? cleanBody(result.data.text) : '', callId: result.callId || null };
}

// The entries behind one figure, written in one statement however many
// there are (a five-year period has tens of thousands; one row at a time
// took thousands of queries, LOAD-14).
async function linkEntries(trx, figureId, entryIds) {
  for (let i = 0; i < entryIds.length; i += 5000) {
    await trx.raw('insert into update_figure_entry (figure_id, entry_id) select ?, unnest(?::uuid[]) on conflict do nothing', [figureId, entryIds.slice(i, i + 5000)]);
  }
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
      const [figure] = await trx('update_figure').insert({ donor_update_id: row.id, label: f.label, value: f.value, unit: f.unit, sort_order: i + 1 }).returning('id');
      await linkEntries(trx, figure.id, f.entryIds);
    }
    return row;
  });
  const figures = await figuresFor(update.id);
  const draft = await draftWithAi(update, figures, userId);
  await knex('donor_update').where({ id: update.id }).update({ body: draft.text, ai_call_id: draft.callId });
  return { id: update.id, aiOk: draft.ok };
}

function figuresFor(updateId, db = knex) {
  return db('update_figure as f')
    .where({ donor_update_id: updateId })
    .orderBy('sort_order')
    .select('f.*', db.raw('(select count(*)::int from update_figure_entry e where e.figure_id = f.id) as entry_count'));
}

// ---------------------------------------------------------------- have the figures changed? (ENT-01)
/** True while a newsletter's figures still follow the data: before it starts going out. */
const figuresAreLive = (update) => update.status === 'draft' || update.status === 'approved';

/**
 * Compares saved figures with a fresh calculation.
 * Returns the differences: [{ key, label, before, after }] where before and
 * after are display texts ("1,059") or null when the figure is missing on
 * that side. An empty list means the newsletter still matches the data.
 */
function compareFigures(saved, computed) {
  const fresh = new Map(computed.map((f) => [f.label, f]));
  const seen = new Set();
  const changes = [];
  for (const figure of saved) {
    const label = currentLabel(figure.label);
    const now = fresh.get(label);
    seen.add(label);
    if (!now) changes.push({ key: figureKey(figure), label: figure.label, before: displayValue(figure), after: null });
    else if (Number(now.value) !== Number(figure.value)) changes.push({ key: figureKey(figure), label, before: displayValue(figure), after: displayValue(now) });
  }
  for (const now of computed) {
    if (!seen.has(now.label)) changes.push({ key: null, label: now.label, before: null, after: displayValue(now) });
  }
  return changes;
}

/** What "Refresh figures" would change for this newsletter right now ([] = nothing, or it was already sent). */
async function figureChanges(update, figures, db = knex) {
  if (!figuresAreLive(update)) return [];
  const computed = await computeFigures(update.period_start, update.period_end, { rateAsOf: update.created_at, db });
  return compareFigures(figures, computed);
}

/**
 * Recalculates and saves the figures of a draft or approved newsletter.
 * Placeholders keep their numbers ({{F1}} stays the same figure). An approved
 * newsletter whose figures changed goes back to draft: the person who
 * approved it approved different numbers.
 * Returns { changes, backToDraft } or null when the newsletter can no longer change.
 */
async function refreshFigures(updateId) {
  return knex.transaction(async (trx) => {
    // Locked, so a Send pressed at the same moment waits and then sees the new figures.
    const update = await trx('donor_update').where({ id: updateId }).forUpdate().first();
    if (!update || !figuresAreLive(update)) return null;
    const saved = await figuresFor(updateId, trx);
    const computed = await computeFigures(update.period_start, update.period_end, { rateAsOf: update.created_at, db: trx });
    const changes = compareFigures(saved, computed);
    const fresh = new Map(computed.map((f) => [f.label, f]));
    let nextOrder = saved.reduce((max, f) => Math.max(max, f.sort_order), 0) + 1;
    const kept = new Set();
    for (const figure of saved) {
      const label = currentLabel(figure.label);
      const now = fresh.get(label);
      if (!now) {
        // No longer calculated at all (for example a pillar was renamed).
        // Its placeholder then shows as invalid in the text, which blocks approval.
        await trx('update_figure').where({ id: figure.id }).del();
        continue;
      }
      kept.add(label);
      await trx('update_figure').where({ id: figure.id }).update({ label, value: now.value, unit: now.unit });
      await trx('update_figure_entry').where({ figure_id: figure.id }).del();
      await linkEntries(trx, figure.id, now.entryIds);
    }
    for (const now of computed) {
      if (kept.has(now.label)) continue;
      const [figure] = await trx('update_figure').insert({ donor_update_id: updateId, label: now.label, value: now.value, unit: now.unit, sort_order: nextOrder }).returning('id');
      nextOrder += 1;
      await linkEntries(trx, figure.id, now.entryIds);
    }
    const backToDraft = update.status === 'approved' && changes.length > 0;
    if (backToDraft) await trx('donor_update').where({ id: updateId }).update({ status: 'draft', approved_by: null, approved_at: null });
    return { changes, backToDraft };
  });
}

// ---------------------------------------------------------------- typed numbers and dates
// A number typed by hand (by the AI or a person) did not come from the data,
// so it is flagged for a person to check. Dates are not figures and are never
// flagged (v0.3): a newsletter is full of them ("results up to December 1,
// 2026") and flagging them taught people to ignore the warning.
//
// How it works: find every stretch of text that is a date, or another kind
// of number that is clearly not a figure, then flag only the digits outside
// those stretches.
//
//   Not flagged: dates                     Still flagged: typed figures
//   December 1, 2026    Dec 1              about 40 families
//   1 December 2026     1st of December    1,250 people
//   November 2026       Nov. 2026          3 water tanks
//   Nov 1 to Nov 30     November 1-30      SBD 12,500.50
//   1 to 30 November    12/01/2026         40%
//   2026-12-01          2026               20261 (not a year)
//   Q3 2026                                15 market vendors
//                                          12 marine mechanics
//   Not flagged: other non-figures         25 separate villages
//   1. First point (a list number)         20 decent builders
//   +677 715 0132  (a phone number)        March 15,000 (not a day)
//   PO Box 739
//   9:30 am to 4 pm
//   COVID-19
//   21st century
//   2025-26 school year
//
// v0.4 (ENT-07): a month name must be a whole word. Before, "15 market
// vendors" was read as "15 Mar" and "20 decent builders" as "20 Dec", so
// real counts slipped through. The lower-case word "may" is never read as a
// month, because it is almost always the verb ("3 may be enough").
//
// TODO: a bare number from 1900 to 2099 is always read as a year, so "2026
// families" is not flagged, and "May 12 families" is read as the date May 12.
// The team accepted "a year is fine"; revisit if that hides real mistakes.
const MONTH = '\\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?';
// A day of the month standing alone: not the start or end of a longer number.
const DAY = '(?<![\\d.,])(?:3[01]|[12]\\d|0?[1-9])(?:st|nd|rd|th)?(?![\\d]|[.,]\\d)';
const YEAR = '(?:19|20)\\d\\d(?![\\d]|[.,]\\d)';
const TO = '\\s*(?:to|through|until|and|-|\\u2013|\\u2014)\\s*'; // "to", a hyphen or a dash between two days

// Longest forms first, so "December 1, 2026" is taken whole before "December 1".
const DATE_PATTERNS = [
  `${MONTH}\\s+${DAY}${TO}(?:${MONTH}\\s+)?${DAY}(?:,?\\s+${YEAR})?`, // November 1-30, 2026    Nov 1 to Nov 30
  `${MONTH}\\s+${DAY}(?:,?\\s+${YEAR})?`, //                             December 1, 2026       Dec 1
  `${DAY}${TO}${DAY}\\s+(?:of\\s+)?${MONTH}(?:,?\\s+${YEAR})?`, //       1 to 30 November 2026
  `${DAY}\\s+(?:of\\s+)?${MONTH}(?:,?\\s+${YEAR})?`, //                  1 December 2026        1st of December
  `${MONTH},?\\s+${YEAR}`, //                                            November 2026
  `\\b(?:19|20)\\d\\d-\\d{2}-\\d{2}\\b`, //                              2026-12-01
  `\\b\\d{1,2}[/.]\\d{1,2}[/.](?:\\d{4}|\\d{2})\\b`, //                  12/01/2026             1.12.26
  `\\bQ[1-4]\\s+${YEAR}`, //                                             Q3 2026
  `(?<![\\d.,])(?:19|20)\\d\\d\\s?[-/\\u2013]\\s?(?:\\d{4}|\\d{2})(?![\\d]|[.,]\\d)`, // 2025-26 (a school year), 2025/2026
  `(?<![\\d.,])${YEAR}`, //                                              2026 (a year standing alone)
];
const DATE = new RegExp(DATE_PATTERNS.join('|'), 'gi');

// Numbers that are not dates but are not figures either. Each has its own
// flags, so they are separate expressions.
const NOT_FIGURES = [
  /^[ \t]*(?:[-*+>][ \t]+)*\d{1,3}[.)](?=[ \t])/gm, //          1. First point   2) Second   (the number of a list item)
  /\+\d[\d ().-]{5,}\d/g, //                                     +677 715 0132
  /\bP\.?\s?O\.?\s*Box\s+\d+\b/gi, //                            PO Box 739
  /(?<![\d.,:])\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\b\.?)?/gi, // 9:30   9:30 am   14:05
  /(?<![\d.,:])\d{1,2}\s*[ap]\.?m\b\.?/gi, //                    4 pm   9am
  /\b(?!SBD|USD|AUD|NZD)[A-Z]{2,}-\d{1,4}\b/g, //                COVID-19 (a name; currency codes are left for the check)
  /(?<![\d.,])\d+(?:st|nd|rd|th)\b/gi, //                        21st century
];
const DIGITS = /\d[\d,.]*\d|\d/g;

/** The stretches of `text` that hold dates and other non-figures, as merged [start, end) pairs in order. */
function skippedRanges(text) {
  const ranges = [];
  for (const match of text.matchAll(DATE)) {
    // "may" in lower case is the verb, not the month.
    if (/\bmay\b/.test(match[0])) continue;
    ranges.push([match.index, match.index + match[0].length]);
  }
  for (const pattern of NOT_FIGURES) {
    for (const match of text.matchAll(pattern)) ranges.push([match.index, match.index + match[0].length]);
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

/**
 * Calls onNumber(digits) for each typed number in a piece of prose that is
 * not part of a date (or another non-figure), and returns the prose with each
 * of those numbers replaced by what onNumber returned (or unchanged when it
 * returns nothing). Dates are left exactly as written.
 */
function replaceTypedNumbers(prose, onNumber) {
  const text = String(prose || '');
  let out = '';
  let from = 0;
  const outside = (piece) => piece.replace(DIGITS, (digits) => {
    const replacement = onNumber(digits);
    return replacement === undefined ? digits : replacement;
  });
  for (const [start, end] of skippedRanges(text)) {
    out += outside(text.slice(from, start)) + text.slice(start, end);
    from = end;
  }
  return out + outside(text.slice(from));
}

/** The typed numbers in a piece of prose, dates and other non-figures left out. */
function typedNumbers(prose) {
  const found = [];
  replaceTypedNumbers(prose, (digits) => { found.push(digits); });
  return found;
}

// ---------------------------------------------------------------- checking and rendering
/**
 * Finds what needs a person's attention in the text:
 *   unknown    anything that looks like a placeholder but is not a valid one:
 *              {{F99}} (no such figure), {{f1}}, {{total}}, {F2}, a stray {{
 *              These BLOCK approval: they would be emailed as typed.
 *   rawNumbers numbers typed outside a placeholder (dates are not counted).
 *              The approver confirms they checked them.
 */
function check(body, figures) {
  const keys = new Set(figures.map(figureKey));
  const unknown = [];
  const stripped = cleanBody(body).replace(TOKEN, (match, n) => {
    if (n === undefined || !keys.has(`F${Number(n)}`)) unknown.push(match);
    return ' ';
  });
  // Web addresses in Markdown links are not prose, so their digits are ignored.
  const prose = stripped.replace(/\]\([^)]*\)/g, ']');
  return { unknown: [...new Set(unknown)], rawNumbers: [...new Set(typedNumbers(prose))] };
}

/**
 * Markdown with placeholders to HTML for the admin preview. Each placeholder
 * becomes its saved number, linked to the page listing its source entries.
 * Typed numbers and invalid placeholders are highlighted.
 */
function renderAdmin(update, figures) {
  const byKey = new Map(figures.map((f) => [figureKey(f), f]));
  // Each placeholder is swapped for a marker (OPEN, its position in `slots`,
  // CLOSE) while Markdown runs, then the marker is swapped for HTML.
  const slots = [];
  const marked = cleanBody(update.body).replace(TOKEN, (match, n) => {
    const figure = n === undefined ? null : byKey.get(`F${Number(n)}`);
    slots.push(figure ? { figure } : { invalid: match });
    return `${OPEN}${slots.length - 1}${CLOSE}`;
  });
  const html = markdown.render(marked);
  // Work on the text between tags only, so attributes are never touched.
  return html
    .split(/(<[^>]+>)/)
    .map((part) => {
      // A marker that ended up inside a tag (a placeholder typed in a link's address) is dropped.
      if (part.startsWith('<')) return part.replace(MARKER_ALL, '');
      // Split again into placeholder markers and ordinary prose, so only
      // prose is searched for typed numbers.
      return part
        .split(MARKER)
        .map((piece) => {
          const slot = piece.startsWith(OPEN) ? slots[Number(piece.slice(1, -1))] : null;
          if (!slot) return replaceTypedNumbers(piece.replace(MARKER_ALL, ''), (digits) => `<mark class="raw-number" title="Typed number, not from the data">${digits}</mark>`);
          if (slot.invalid) return `<mark class="raw-number bad-placeholder" title="Not a valid placeholder">${escapeHtml(slot.invalid)}</mark>`;
          return `<a class="figure-link" href="/admin/updates/${update.id}/figures/${slot.figure.id}" title="${escapeHtml(slot.figure.label)}: see source entries">${escapeHtml(formatValue(slot.figure))}</a>`;
        })
        .join('');
    })
    .join('');
}

/** The text with every valid placeholder replaced by its plain number (still Markdown). */
function fillPlaceholders(body, figures) {
  const byKey = new Map(figures.map((f) => [figureKey(f), f]));
  return cleanBody(body).replace(TOKEN, (match, n) => {
    const figure = n === undefined ? null : byKey.get(`F${Number(n)}`);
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

// ---------------------------------------------------------------- unsubscribe links
// Signed with the server secret, so the link needs no stored token and
// cannot be guessed for another contact.
function unsubscribeToken(contactId) {
  return crypto.createHmac('sha256', config.sessionSecret).update(`unsubscribe:${contactId}`).digest('hex').slice(0, 40);
}

function unsubscribeUrl(contactId) {
  return `${config.appBaseUrl}/unsubscribe/${contactId}/${unsubscribeToken(contactId)}`;
}

function validUnsubscribe(contactId, token) {
  const expected = Buffer.from(unsubscribeToken(contactId));
  // Compared as bytes: a token with accented characters has more bytes than
  // letters, and timingSafeEqual throws on buffers of different lengths (ERR-04).
  const given = Buffer.from(typeof token === 'string' ? token : '');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// ---------------------------------------------------------------- sending
// Who may receive the newsletter: opted in, and neither archived nor erased.
const optedIn = (query, alias = 'contact') => query.whereNotNull(`${alias}.newsletter_opt_in_at`).whereNull(`${alias}.archived_at`).whereNull(`${alias}.erased_at`);

/** Contacts who opted in to updates and are neither archived nor erased (pass a limit for a preview list). */
function recipients({ limit = null } = {}) {
  const query = optedIn(knex('contact')).orderBy('id').select('id', 'first_name', 'last_name', 'email');
  return limit ? query.limit(limit) : query;
}

/** How many contacts would receive a newsletter sent now. */
async function recipientCount() {
  return Number((await optedIn(knex('contact')).count('* as n').first()).n);
}

/**
 * Sends the update to one address. contactId is null for "Send test to me".
 * existingId is the queued crm.email_message row this send fulfils (a real
 * send); without it a new row is written (a test send).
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
async function sendOne(update, figures, { to, contactId = null, sentBy, test = false, existingId = null }) {
  // A test send has no subscriber, so its link points nowhere real.
  const unsubscribe = contactId ? unsubscribeUrl(contactId) : `${config.appBaseUrl}/unsubscribe/0/test-link`;
  const message = await renderEmail('donor_update', { title: update.title, body: fillPlaceholders(update.body, figures), test, unsubscribeUrl: unsubscribe });
  return email.send({
    to,
    ...message,
    contactId,
    sentByUserId: sentBy,
    existingId,
    headers: [
      { name: 'List-Unsubscribe', value: `<${unsubscribe}>` },
      { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
    ],
  });
}

// How a send to all subscribers works (ENT-09, LOAD-14):
//
//   startSend   one transaction: the newsletter goes from "approved" to
//               "sending", and one crm.email_message row per subscriber is
//               written as "queued". From here on the list of who gets it is
//               in the database, not in a web request's memory.
//   runSend     takes the queued rows one at a time. Just before each email
//               it checks again that the contact is still opted in; someone
//               who unsubscribed (or was archived or erased) a second ago is
//               taken off the queue and gets nothing. Each row ends as
//               "sent" or "failed". When no queued row is left the
//               newsletter becomes "sent".
//   heartbeat   the sending process writes the time after every email. If
//               the server restarts mid-send the heartbeat goes stale, the
//               page offers "Continue sending", and continueSend picks up
//               the rows that are still queued. Nobody who was already sent
//               to is emailed again.
//
// The web request that starts a send waits only a few seconds; a long send
// carries on in the background while the page shows its progress.
const HEARTBEAT_STALE_SECONDS = 90;
const running = new Set(); // newsletters this process is sending right now

/** Counts of this newsletter's emails by state: { queued, sent, failed, total }. */
async function progress(updateId, db = knex) {
  const rows = await db('email_message').where({ donor_update_id: updateId }).groupBy('status').select('status', db.raw('count(*)::int as n'));
  const counts = { queued: 0, sent: 0, failed: 0 };
  for (const row of rows) counts[row.status] = row.n;
  return { ...counts, total: counts.queued + counts.sent + counts.failed };
}

/** True while some process is working through this newsletter's queue. */
function isSendActive(update) {
  if (update.status !== 'sending') return false;
  if (running.has(update.id)) return true;
  return Boolean(update.send_heartbeat_at) && Date.now() - new Date(update.send_heartbeat_at).getTime() < HEARTBEAT_STALE_SECONDS * 1000;
}

/**
 * Moves an approved newsletter to "sending" and queues one email per
 * subscriber. Returns { started: true, queued } or { started: false, reason }
 * where reason is 'status' (someone else got there first, or it is not
 * approved) or 'nobody' (no subscribers).
 */
async function startSend(updateId, userId) {
  return knex.transaction(async (trx) => {
    // The row lock makes two people pressing Send at the same moment take turns;
    // the second finds the status already changed.
    const update = await trx('donor_update').where({ id: updateId }).forUpdate().first();
    if (!update || update.status !== 'approved') return { started: false, reason: 'status', status: update ? update.status : null };
    const figures = await figuresFor(updateId, trx);
    // Until an email is really sent its row holds the text without the
    // personal unsubscribe link; sending replaces it with what was sent.
    const text = toPlainText(fillPlaceholders(update.body, figures));
    const inserted = await trx.raw(
      `insert into email_message (contact_id, to_email, email_type, subject, body, sent_by_user_id, status, donor_update_id)
       select c.id, c.email, 'donor_update', ?, ?, ?, 'queued', ?
       from contact c
       where c.newsletter_opt_in_at is not null and c.archived_at is null and c.erased_at is null
       order by c.id
       on conflict (donor_update_id, contact_id) where donor_update_id is not null do nothing`,
      [update.title.slice(0, 200), text, userId, updateId]
    );
    if (inserted.rowCount === 0) return { started: false, reason: 'nobody' };
    await trx('donor_update').where({ id: updateId }).update({ status: 'sending', sent_by: userId, send_heartbeat_at: trx.fn.now() });
    return { started: true, queued: inserted.rowCount };
  });
}

/**
 * Works through the queue of a newsletter that is "sending".
 *   limit  stop after this many queue rows (used by tests to imitate a
 *          server that stopped part-way; a real send has no limit)
 * Returns { sent, failed, skipped, finished } for this run, or { busy: true }
 * when this process is already sending it. Never throws.
 */
async function runSend(updateId, { limit = Infinity } = {}) {
  if (running.has(updateId)) return { busy: true };
  running.add(updateId);
  const done = { sent: 0, failed: 0, skipped: 0, finished: false };
  try {
    const update = await knex('donor_update').where({ id: updateId }).first();
    if (!update || update.status !== 'sending') return done;
    const figures = await figuresFor(updateId);
    while (done.sent + done.failed + done.skipped < limit) {
      const row = await knex('email_message as m')
        .leftJoin('contact as c', 'c.id', 'm.contact_id')
        .where({ 'm.donor_update_id': updateId, 'm.status': 'queued' })
        .orderBy('m.id')
        .first('m.id', 'm.contact_id', 'c.email', 'c.newsletter_opt_in_at', 'c.archived_at', 'c.erased_at');
      if (!row) break;
      // The opt-in is read here, a moment before the email goes, not from
      // the list made when Send was pressed.
      const stillWanted = row.contact_id && row.newsletter_opt_in_at && !row.archived_at && !row.erased_at;
      if (!stillWanted) {
        await knex('email_message').where({ id: row.id, status: 'queued' }).del();
        done.skipped += 1;
      } else {
        const result = await sendOne(update, figures, { to: row.email, contactId: row.contact_id, sentBy: update.sent_by, existingId: row.id });
        // Whatever happened, this row must leave the queue, or the loop would never end.
        await knex('email_message').where({ id: row.id, status: 'queued' }).update({ status: 'failed' });
        if (result.ok) done.sent += 1;
        else done.failed += 1;
      }
      await knex('donor_update').where({ id: updateId }).update({ send_heartbeat_at: knex.fn.now() });
    }
    const left = await knex('email_message').where({ donor_update_id: updateId, status: 'queued' }).first('id');
    if (!left) {
      const closed = await knex('donor_update').where({ id: updateId, status: 'sending' }).update({ status: 'sent', sent_at: knex.fn.now(), send_heartbeat_at: null });
      if (closed) {
        done.finished = true;
        const totals = await progress(updateId);
        await audit.log(null, {
          action: 'send',
          table: 'cms.donor_update',
          recordId: updateId,
          userId: update.sent_by,
          summary: `Finished sending donor newsletter "${update.title}": ${totals.sent} sent${totals.failed ? `, ${totals.failed} failed` : ''}${done.skipped ? `, ${done.skipped} left out because they unsubscribed during the send` : ''}`,
          changes: { status: ['sending', 'sent'], sent: [null, totals.sent], failed: [null, totals.failed] },
        });
      }
    }
  } catch (err) {
    // The queue is still in the database; "Continue sending" resumes it.
    console.error(`Sending donor newsletter ${updateId} stopped: ${err.message}`);
  } finally {
    running.delete(updateId);
  }
  return done;
}

/**
 * Takes over a send whose process stopped (stale heartbeat). The database
 * decides who takes over, so two people pressing "Continue sending" at once
 * start one run. Returns true when this call took it over.
 */
async function claimStalledSend(updateId) {
  if (running.has(updateId)) return false;
  const claimed = await knex('donor_update')
    .where({ id: updateId, status: 'sending' })
    .where((w) => w.whereNull('send_heartbeat_at').orWhereRaw(`send_heartbeat_at < now() - interval '${HEARTBEAT_STALE_SECONDS} seconds'`))
    .update({ send_heartbeat_at: knex.fn.now() });
  return claimed > 0;
}

module.exports = {
  computeFigures,
  compareFigures,
  figureChanges,
  figuresAreLive,
  refreshFigures,
  storiesForAi,
  removeNames,
  create,
  draftWithAi,
  figuresFor,
  figureKey,
  formatValue,
  displayValue,
  periodLabel,
  cleanBody,
  check,
  typedNumbers,
  renderAdmin,
  fillPlaceholders,
  toPlainText,
  recipients,
  recipientCount,
  sendOne,
  startSend,
  runSend,
  claimStalledSend,
  isSendActive,
  progress,
  unsubscribeUrl,
  validUnsubscribe,
  HEARTBEAT_STALE_SECONDS,
};
