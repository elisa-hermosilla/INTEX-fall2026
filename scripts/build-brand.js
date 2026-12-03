// Builds the logo and icon files in public/brand/ from the team's corrected
// brand set (npm run brand:build).
//
// The originals live in
//   project-instructions/Logos/Logos redone/SRC-complete-brand-assets/
// (not in Git, never read while the app runs). They are large PNGs, so this
// script makes small copies at the sizes the pages really show, plus a
// double-size copy of each for sharp phone and laptop screens. The output IS
// committed, so teammates and the server never need the originals or this
// script.
//
// Run it again only when the artwork changes:
//   npm run brand:build
//   npm run brand:build -- "C:\path\to\SRC-complete-brand-assets"
//
// About the artwork (v0.5):
//   - This corrected set spells "Rise & Care Association" correctly in the
//     horizontal ("full") and stacked ("compact") logos. The OLD folder,
//     project-instructions/Logos/logos/, has misspelled horizontal logos and
//     is never read. If a file listed below is missing the build stops; it
//     does not fall back to the old files.
//   - Every item comes "rounded" and "square". The site uses ROUNDED wherever
//     it draws the logo itself. SQUARE is used only where the phone rounds
//     the icon itself: the maskable manifest icon and the Apple touch icon.
//   - Only "transparent" files are used (v0.6). Emails used the
//     "white-background" logo until a phone in dark mode showed it as a
//     hard-edged white rectangle cropped tight to the art. The email layout
//     now draws its own white, rounded, padded box and puts the transparent
//     logo inside it (views/emails/layout.ejs).

const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const SOURCE = process.argv[2] || path.join(__dirname, '..', 'project-instructions', 'Logos', 'Logos redone', 'SRC-complete-brand-assets');
const OUT = path.join(__dirname, '..', 'public', 'brand');

const WHITE = '#FFFFFF';

// [source file, output name, width in CSS pixels]. Each is written at 1x and 2x.
const SIZES = [
  // The horizontal logo, color. On the teal bands (public top bar and footer,
  // admin sidebar, Site Management preview) it sits on a small white chip:
  // after review the team chose the colored logo over the white one, and its
  // dark lettering cannot be read on teal without the chip.
  ['full-logos/transparent/full-rounded-color.png', 'logo-full-color', 176],
  // The horizontal logo for HTML emails. Transparent: the white comes from
  // the box the email layout draws around it, which stays white in dark mode.
  ['full-logos/transparent/full-rounded-color.png', 'logo-email', 220],
  // The stacked logo: sign-in pages.
  ['compact-logos/transparent/compact-rounded-color.png', 'logo-stacked-color', 168],
  // The icon alone.
  ['icons/transparent/icon-rounded-color.png', 'icon-color', 40], // photo placeholder
  ['icons/transparent/icon-rounded-color.png', 'icon-color-lg', 72], // field app sign-in and install pop-up
];

// Files used directly, at the size the team exported them.
const TAB_ICON = 'app-sizes/transparent/32/icon-rounded-color.png';
const APP_192 = 'app-sizes/transparent/192/icon-rounded-color.png';
const APP_512 = 'app-sizes/transparent/512/icon-rounded-color.png';
const SQUARE_512 = 'app-sizes/transparent/512/icon-square-color.png';

// The artwork has an uneven transparent margin. Trimming it first means the
// width we ask for is the width of the drawing itself.
const trimmed = (file) => sharp(path.join(SOURCE, file)).trim().png().toBuffer();

const png = (image) => image.png({ compressionLevel: 9, palette: true, quality: 90, effort: 10 }).toBuffer();

async function write(name, buffer) {
  await fs.writeFile(path.join(OUT, name), buffer);
  console.log(`  ${name.padEnd(30)} ${(buffer.length / 1024).toFixed(1)} KB`);
}

/** A .ico file is a small directory followed by ordinary PNG images. */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // 1 = icon
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size, 0); // width
    entry.writeUInt8(size, 1); // height
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

async function main() {
  // Every file must be there before anything is written. A missing file stops
  // the build; the old, misspelled artwork is never used instead.
  const needed = [...SIZES.map(([file]) => file), TAB_ICON, APP_192, APP_512, SQUARE_512];
  const missing = [];
  for (const file of needed) {
    try {
      await fs.access(path.join(SOURCE, file));
    } catch (err) {
      missing.push(file);
    }
  }
  if (missing.length === needed.length) {
    console.log(`No logo artwork found in\n  ${SOURCE}\nNothing was changed. The files already in public/brand/ are the ones the app uses.`);
    return;
  }
  if (missing.length) throw new Error(`these files are missing from ${SOURCE}:\n  ${missing.join('\n  ')}\nNothing was changed.`);
  await fs.mkdir(OUT, { recursive: true });

  for (const [file, name, width] of SIZES) {
    const source = await trimmed(file);
    await write(`${name}.png`, await png(sharp(source).resize({ width })));
    await write(`${name}@2x.png`, await png(sharp(source).resize({ width: width * 2 })));
    const { width: w, height: h } = await sharp(source).metadata();
    console.log(`    shown at ${width} x ${Math.round((width * h) / w)}`);
  }

  // Field app top bar (v0.6): the color icon with a thin white border, so its
  // teal edge stands out on the teal bar. The border is part of the picture
  // (not CSS on the image), so it follows the icon's rounded corners exactly:
  // a white rounded square with the icon set 2 px inside it (at 36 px).
  {
    const icon = await trimmed('icons/transparent/icon-rounded-color.png');
    // The icon's corner radius, measured from the artwork: how far along the
    // top edge the first solid pixel is.
    const { data, info } = await sharp(icon).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let corner = 0;
    while (corner < info.width && data[corner * 4 + 3] < 128) corner += 1;
    for (const [suffix, size] of [['', 36], ['@2x', 72]]) {
      const border = Math.round(size / 18); // 2 px at 36
      const inner = size - border * 2;
      const radius = (corner / info.width) * inner + border;
      const plate = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" fill="${WHITE}"/></svg>`);
      const inside = await sharp(icon).resize(inner, inner).png().toBuffer();
      await write(`icon-color-bordered${suffix}.png`, await png(sharp(plate).composite([{ input: inside, top: border, left: border }])));
    }
  }

  // Browser tab icons: the team's own 32 px export, transparent so no white
  // corners show on a dark tab bar. The .ico holds 16, 32 and 48 px copies.
  const file = (name) => path.join(SOURCE, name);
  await write('favicon-32.png', await png(sharp(file(TAB_ICON))));
  const icoImages = [
    { size: 16, data: await sharp(file(TAB_ICON)).resize(16, 16).png({ compressionLevel: 9 }).toBuffer() },
    { size: 32, data: await sharp(file(TAB_ICON)).png({ compressionLevel: 9 }).toBuffer() },
    { size: 48, data: await sharp(file(APP_192)).resize(48, 48).png({ compressionLevel: 9 }).toBuffer() },
  ];
  await write('favicon.ico', ico(icoImages));

  // Installed-app icons (the field app's manifest), purpose "any": rounded.
  await write('icon-192.png', await png(sharp(file(APP_192))));
  await write('icon-512.png', await png(sharp(file(APP_512))));
  // Purpose "maskable": the phone cuts its own shape (circle, squircle ...)
  // out of this, so it is the SQUARE icon, which fills the whole canvas.
  await write('icon-maskable-512.png', await png(sharp(file(SQUARE_512)).flatten({ background: WHITE })));
  // iPhones round the corners themselves and do not support transparency
  // here (it turns black): the square icon, 180 px, with no transparent pixels.
  await write('apple-touch-icon.png', await png(sharp(file(SQUARE_512)).flatten({ background: WHITE }).resize(180, 180)));

  await stampManifest();
  console.log(`Done. Files are in ${OUT}`);
}

// v0.7: the field app's manifest names its icons with the icon version
// (?v=<hash of the icon files>). An installed app only refreshes its icon
// when the manifest changes, so new artwork must change the manifest too.
// The manifest is a static file, so the version is written into it here.
async function stampManifest() {
  const { brandVersion } = require('../src/services/brand-version');
  const manifestFile = path.join(__dirname, '..', 'public', 'app', 'manifest.webmanifest');
  const text = await fs.readFile(manifestFile, 'utf8');
  const stamped = text.replace(/("src": "\/brand\/[^"?]+)(\?v=[0-9a-f]+)?"/g, `$1?v=${brandVersion()}"`);
  if (stamped !== text) await fs.writeFile(manifestFile, stamped);
  console.log(`Field app manifest: icons at version ${brandVersion()}`);
}

main().catch((err) => {
  console.error(`Brand build failed: ${err.message}`);
  process.exitCode = 1;
});
