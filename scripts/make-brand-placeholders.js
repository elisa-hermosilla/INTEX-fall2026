// Generates the PLACEHOLDER brand files in public/brand/ until the team's
// real logo is ready. When it is, replace the files in public/brand/ with the
// real ones (same names) and nothing else needs to change.
//
// Usage: node scripts/make-brand-placeholders.js

const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const OUT = path.join(__dirname, '..', 'public', 'brand');
const TEAL = '#006C73';
const INK = '#0E3038';
const WHITE = '#FFFFFF';

// The dashed "LOGO" box from the mock-ups.
const mark = (stroke, fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">
  <rect x="1.500" y="1.500" width="37" height="37" rx="7" fill="${fill}" stroke="${stroke}" stroke-width="1.500" stroke-dasharray="4 3"/>
  <text x="20" y="24" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="9.500" font-weight="700" fill="${stroke}">LOGO</text>
</svg>
`;

// Full version: mark plus the name (Georgia, as in the font hand-off).
const full = (color, fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="48" viewBox="0 0 360 48">
  <rect x="1.500" y="5.500" width="37" height="37" rx="7" fill="${fill}" stroke="${color}" stroke-width="1.500" stroke-dasharray="4 3"/>
  <text x="20" y="28" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="9.500" font-weight="700" fill="${color}">LOGO</text>
  <text x="52" y="31" font-family="Georgia, serif" font-size="20" font-weight="700" fill="${color}">Solomon Rise &amp; Care Association</text>
</svg>
`;

// App icon: initials on brand teal, so the field app can be installed.
// "pad" leaves the safe zone that maskable icons need.
const appIcon = (size, pad) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="${TEAL}"/>
  <text x="256" y="${pad ? 300 : 318}" text-anchor="middle" font-family="Georgia, serif" font-size="${pad ? 170 : 220}" font-weight="700" fill="${WHITE}">SR</text>
</svg>`;

// A .ico file is a small header followed by a PNG.
function icoFromPng(png, size) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(size, 6); // width
  header.writeUInt8(size, 7); // height
  header.writeUInt8(0, 8); // palette
  header.writeUInt8(0, 9); // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14); // image size
  header.writeUInt32LE(22, 18); // image offset
  return Buffer.concat([header, png]);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'icon.svg'), mark(INK, WHITE));
  fs.writeFileSync(path.join(OUT, 'icon-white.svg'), mark(WHITE, 'none'));
  fs.writeFileSync(path.join(OUT, 'logo.svg'), full(INK, WHITE));
  fs.writeFileSync(path.join(OUT, 'logo-white.svg'), full(WHITE, 'none'));

  await sharp(Buffer.from(appIcon(192, false))).png().toFile(path.join(OUT, 'icon-192.png'));
  await sharp(Buffer.from(appIcon(512, false))).png().toFile(path.join(OUT, 'icon-512.png'));
  await sharp(Buffer.from(appIcon(512, true))).png().toFile(path.join(OUT, 'icon-maskable-512.png'));

  const small = await sharp(Buffer.from(appIcon(32, false))).resize(32, 32).png().toBuffer();
  fs.writeFileSync(path.join(OUT, 'favicon.ico'), icoFromPng(small, 32));

  console.log(`Placeholder brand files written to ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
