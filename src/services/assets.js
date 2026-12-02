// Versioned addresses for the site's own stylesheets and scripts (PUB-06).
//
// A browser may keep a file for a year only if its address changes whenever
// the file does. asset('/css/public.css') gives '/css/public.css?v=3fa9c2d41b':
// the version is a short hash of the CONTENT of every file in public/css and
// public/js, worked out once when the first page is rendered. A deploy that
// changes any of them gives every page new addresses, so nobody is left with
// an old stylesheet; between deploys the files come from the browser's own
// cache (the static file handler in app.js sends "immutable, one year" for
// addresses that carry ?v=, and its short cache for ones that do not).
//
// Templates call asset(...) (it is in app.locals); files outside /css/ and /js/
// (images, vendor libraries, the service worker) are returned unchanged.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
let version = null;
let computedAt = 0;
// On a developer's computer files are edited all day, so the version is worked
// out again every few seconds; in production the files only change with a deploy.
const REFRESH_MS = 3000;

function computeVersion() {
  const hash = crypto.createHash('sha1');
  for (const dir of ['css', 'js']) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(PUBLIC_DIR, dir)).sort();
    } catch {
      // a missing folder just contributes nothing
    }
    for (const name of names) {
      const file = path.join(PUBLIC_DIR, dir, name);
      if (!fs.statSync(file).isFile()) continue;
      hash.update(`${dir}/${name}\n`).update(fs.readFileSync(file));
    }
  }
  return hash.digest('hex').slice(0, 10);
}

/** The version string used in ?v=... (the same for every address until the files change). */
function assetVersion() {
  if (version === null || (!config.isProduction && Date.now() - computedAt > REFRESH_MS)) {
    version = computeVersion();
    computedAt = Date.now();
  }
  return version;
}

/** '/css/x.css' -> '/css/x.css?v=<version>'. Anything else is returned as given. */
function asset(href) {
  return typeof href === 'string' && /^\/(css|js)\/[^?#]+$/.test(href) ? `${href}?v=${assetVersion()}` : href;
}

module.exports = { asset, assetVersion };
