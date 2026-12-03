// v0.7: icon addresses carry a version (a hash of the icon files), so a
// browser or an installed app that stored an old icon asks for it again when
// the artwork changes. The page head and the field app's manifest must use
// the same version, and the versioned addresses must still serve the files.

const t = require('./lib')(__filename);
const fs = require('node:fs');
const path = require('node:path');

t.run(async ({ client }) => {
  const { brandVersion, ICON_FILES } = require('../../src/services/brand-version');
  const v = brandVersion();
  t.check('the icon version is a short hash', /^[0-9a-f]{8}$/.test(v), v);

  const web = client();
  for (const page of ['/', '/sign-in', '/app/']) {
    const html = (await web.get(page)).text;
    const links = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)" href="([^"]+)"/g)].map((m) => m[1]);
    t.check(`${page}: the three icon links carry the version`, links.length === 3 && links.every((href) => href.endsWith(`?v=${v}`)), links.join(' '));
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'app', 'manifest.webmanifest'), 'utf8'));
  t.check('the field app manifest names its icons with the same version', manifest.icons.length === 3 && manifest.icons.every((i) => i.src.endsWith(`?v=${v}`)), manifest.icons.map((i) => i.src).join(' '));
  const served = JSON.parse((await web.get('/app/manifest.webmanifest')).text);
  t.check('...and that is the manifest the app serves', JSON.stringify(served.icons) === JSON.stringify(manifest.icons));

  for (const name of ICON_FILES) {
    const res = await web.get(`/brand/${name}?v=${v}`);
    t.check(`/brand/${name} is served at its versioned address`, res.status === 200 && /image/.test(res.headers.get('content-type') || ''), String(res.status));
  }
});
