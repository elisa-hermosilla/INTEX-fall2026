// The sidebar badge counts, remembered for a short time (v0.4, LOAD-08).
//
// Every admin page shows two badges (my open inquiries, entries waiting for
// review). Counting them on every page load was two database queries per
// click for every signed-in person. They are now remembered for 30 seconds,
// in this process only.
//
// The numbers must not look wrong after someone acts, so the memory is
// cleared whenever anything is changed through the app: app.js calls clear()
// after every request that is not a plain read (a save, a decision, a public
// inquiry, a field app sync), and the inquiry follow-up clears it when it
// assigns an owner. With more than one copy of the app running, another copy
// can show a number up to 30 seconds old; the list the badge opens is always
// counted fresh.

const KEEP_MS = 30 * 1000;
const kept = new Map();

/** The remembered value for a key, or the result of count() (remembered for 30 seconds). */
async function cached(key, count) {
  const hit = kept.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await count();
  kept.set(key, { value, until: Date.now() + KEEP_MS });
  // The map cannot grow without limit: old entries go when it gets large.
  if (kept.size > 500) {
    const now = Date.now();
    for (const [k, entry] of kept) if (entry.until <= now) kept.delete(k);
  }
  return value;
}

/** Forgets every remembered count. Called after anything changes. */
function clear() {
  kept.clear();
}

module.exports = { cached, clear, KEEP_MS };
