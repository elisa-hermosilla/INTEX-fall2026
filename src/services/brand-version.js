// A version for the icon files (v0.7).
//
// Why: the icons' addresses never changed (/brand/favicon.ico and so on), so
// a browser or phone that had stored an old icon kept showing it for weeks.
// After the artwork was replaced in v0.5, some people still saw the old icon
// while others saw the new one. An installed app is the stickiest: Android
// and desktop Chrome only look at the icons again when the app's manifest
// changes.
//
// brandAsset('/brand/favicon.ico') gives '/brand/favicon.ico?v=1a2b3c4d': the
// version is a short hash of the CONTENT of the icon files, so it changes
// exactly when the artwork does and never otherwise. The page head uses it,
// and scripts/build-brand.js writes the same version into the field app's
// manifest (public/app/manifest.webmanifest), which is a static file.
//
// This module reads no settings, so the build script can use it too.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const BRAND_DIR = path.join(__dirname, '..', '..', 'public', 'brand');
// The icons a browser or phone stores: tab icons, the Apple icon and the installed-app icons.
const ICON_FILES = ['favicon.ico', 'favicon-32.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];

let version = null;

/** The short hash of the icon files. Worked out once: the files only change with a deploy. */
function brandVersion() {
  if (version === null) {
    const hash = crypto.createHash('sha1');
    for (const name of ICON_FILES) {
      hash.update(`${name}\n`);
      try {
        hash.update(fs.readFileSync(path.join(BRAND_DIR, name)));
      } catch {
        // a missing icon just contributes nothing
      }
    }
    version = hash.digest('hex').slice(0, 8);
  }
  return version;
}

/** '/brand/x.png' -> '/brand/x.png?v=<version>'. Anything else is returned as given. */
function brandAsset(href) {
  return typeof href === 'string' && /^\/brand\/[^?#]+$/.test(href) ? `${href}?v=${brandVersion()}` : href;
}

module.exports = { brandVersion, brandAsset, ICON_FILES };
