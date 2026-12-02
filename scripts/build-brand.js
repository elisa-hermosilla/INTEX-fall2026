// Builds the logo and icon files in public/brand/ from the artwork the team
// was given (npm run brand:build).
//
// The originals live in project-instructions/Logos/ (not in Git, never read
// while the app runs). They are large transparent PNGs, so this script makes
// small copies at the sizes the pages really show, plus a double-size copy of
// each for sharp phone and laptop screens. The output IS committed, so
// teammates and the server never need the originals or this script.
//
// Run it again only when the artwork changes:
//   npm run brand:build
//   npm run brand:build -- "C:\path\to\Logos"
//
// IMPORTANT, about the horizontal "logo-full-*" files: in the artwork we
// received, their small print reads "Rise & Care Assocation" (the second "i"
// of Association is missing). They are deliberately NOT copied into the app.
// Wherever a horizontal logo is wanted, views/partials/logo.ejs shows the
// icon with the name as real text beside it. When corrected files arrive,
// add them to SIZES below and switch the partial; nothing else changes.

const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const SOURCE = process.argv[2] || path.join(__dirname, '..', 'project-instructions', 'Logos');
const OUT = path.join(__dirname, '..', 'public', 'brand');

// Brand colors, the same values as public/css/tokens.css (--surface, --accent-band).
const WHITE = '#FFFFFF';
const TEAL_BAND = '#006C73';

// [source file, output name, width in CSS pixels]. Each is written at 1x and 2x.
const SIZES = [
  ['logos/icon-white.png', 'icon-white', 40], // public top bar and footer, admin sidebar, field app header
  ['logos/icon-color.png', 'icon-color', 40], // light backgrounds: Site Management preview
  ['logos/icon-color.png', 'icon-color-lg', 72], // field app sign-in and install pop-up
  ['logos/logo-stacked-color.png', 'logo-stacked-color', 168], // sign-in pages and emails
];

// The artwork has an uneven transparent margin. Trimming it first means the
// width we ask for is the width of the drawing itself.
const trimmed = (file) => sharp(path.join(SOURCE, file)).trim().png().toBuffer();

const png = (image) => image.png({ compressionLevel: 9, palette: true, quality: 90, effort: 10 }).toBuffer();

async function write(name, buffer) {
  await fs.writeFile(path.join(OUT, name), buffer);
  console.log(`  ${name.padEnd(30)} ${(buffer.length / 1024).toFixed(1)} KB`);
}

/** The icon centered on a solid square, filling `fill` (0 to 1) of its width. */
async function onSquare(iconBuffer, size, fill, background) {
  const inner = Math.round(size * fill);
  const icon = await sharp(iconBuffer).resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background } }).composite([{ input: icon }]);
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
  try {
    await fs.access(path.join(SOURCE, 'logos', 'icon-color.png'));
  } catch (err) {
    console.log(`No logo artwork found in\n  ${SOURCE}\nNothing was changed. The files already in public/brand/ are the ones the app uses.`);
    return;
  }
  await fs.mkdir(OUT, { recursive: true });

  for (const [file, name, width] of SIZES) {
    const source = await trimmed(file);
    await write(`${name}.png`, await png(sharp(source).resize({ width })));
    await write(`${name}@2x.png`, await png(sharp(source).resize({ width: width * 2 })));
  }

  const color = await trimmed('logos/icon-color.png');
  const white = await trimmed('logos/icon-white.png');
  const square = (size) => sharp(color).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } });

  // Browser tab icons. Transparent corners, like the artwork.
  await write('favicon-32.png', await png(square(32)));
  const icoImages = [];
  for (const size of [16, 32, 48]) icoImages.push({ size, data: await square(size).png({ compressionLevel: 9 }).toBuffer() });
  await write('favicon.ico', ico(icoImages));

  // Installed-app icons (the field app's manifest).
  await write('icon-192.png', await png(square(192)));
  await write('icon-512.png', await png(square(512)));
  // "Maskable" icons get their corners cut off by the phone (circle, squircle
  // ...). Only the middle 80% is guaranteed to show, so the white drawing sits
  // inside that, on solid brand teal that fills the whole square.
  await write('icon-maskable-512.png', await png(await onSquare(white, 512, 0.62, TEAL_BAND)));
  // iPhones do not support transparency here (it turns black), so: white square.
  await write('apple-touch-icon.png', await png(await onSquare(color, 180, 0.84, WHITE)));

  console.log(`Done. Files are in ${OUT}`);
}

main().catch((err) => {
  console.error(`Brand build failed: ${err.message}`);
  process.exitCode = 1;
});
