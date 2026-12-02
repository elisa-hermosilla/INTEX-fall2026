// Exchange rate from Solomon Islands dollars (SBD) to US dollars, so public
// pages can show business revenue in a currency US donors recognize.
// This is the app's external API call (IS 403 requirement).
//
// Rules (team decision):
//   - Ask the API at most once a day and save the answer in core.exchange_rate.
//   - If the API is down, use the last saved rate and show its date.
//   - A page never fails because of this: with no rate at all, pages show SBD only.
//
// v0.4 (PUB-05), because a service that accepts the connection and never
// answers used to cost every page view the full wait and one more call:
//   - the wait is 1.5 seconds, not 4;
//   - a failed call is remembered for 30 minutes (per process), and nothing
//     asks the service again until then;
//   - routes call sbdToUsd() only on pages that really show a dollar amount;
//   - "today" and the rate's label are the calendar day in the display time
//     zone (DISPLAY_TIMEZONE), so a US evening is not already "tomorrow".

const config = require('../config');
const knex = require('../db/knex');
const { localDay } = require('../view-helpers');

const BASE = 'SBD';
const QUOTE = 'USD';
const TIMEOUT_MS = 1500; // a slow API must not hold up a page
const RETRY_AFTER_MS = 30 * 60 * 1000; // after a failure, leave the API alone this long

// One request at a time: several pages loading together share the same fetch.
let inFlight = null;
// When the last call failed (milliseconds since 1970), or 0.
let failedAt = 0;

const today = () => localDay();
const isoDate = (d) => (typeof d === 'string' ? d.slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);

function lastSaved() {
  return knex('exchange_rate').where({ base_currency: BASE, quote_currency: QUOTE }).orderBy('rate_date', 'desc').first();
}

async function fetchAndSave() {
  const response = await fetch(config.exchangeRate.url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Exchange rate API answered ${response.status}`);
  const data = await response.json();
  const rate = data && data.rates ? Number(data.rates[QUOTE]) : NaN;
  if (data.result !== 'success' || !Number.isFinite(rate) || rate <= 0) throw new Error('Exchange rate API returned no USD rate');
  const [row] = await knex('exchange_rate')
    .insert({ base_currency: BASE, quote_currency: QUOTE, rate, rate_date: today() })
    .onConflict(['base_currency', 'quote_currency', 'rate_date'])
    .merge({ rate, fetched_at: knex.fn.now() })
    .returning('*');
  return row;
}

/**
 * The current SBD to USD rate.
 * Returns { rate, date, stale } or null when no rate has ever been saved.
 * "stale" is true when today's rate could not be fetched and an older one is used.
 */
async function sbdToUsd() {
  let saved = await lastSaved();
  if ((!saved || isoDate(saved.rate_date) !== today()) && Date.now() - failedAt >= RETRY_AFTER_MS) {
    try {
      inFlight = inFlight || fetchAndSave().finally(() => { inFlight = null; });
      saved = await inFlight;
    } catch (err) {
      failedAt = Date.now();
      console.error(`Exchange rate: using the last saved rate, not asking again for 30 minutes (${err.message})`);
    }
  }
  if (!saved) return null;
  // The date is a plain YYYY-MM-DD string, which fmtDate shows as that calendar day.
  const date = isoDate(saved.rate_date);
  return { rate: Number(saved.rate), date, stale: date !== today() };
}

/** Converts an SBD amount with a rate from sbdToUsd(); null when there is no rate. */
function toUsd(amountSbd, rate) {
  if (!rate || amountSbd === null || amountSbd === undefined) return null;
  return Number(amountSbd) * rate.rate;
}

/** For tests: forget a remembered failure. */
function resetFailure() {
  failedAt = 0;
}

module.exports = { sbdToUsd, toUsd, resetFailure };
