// Copies the photos SR&C gave the team into the app's file storage.
//
// The source folder (project-instructions/, gitignored) is only read here,
// never while the app runs, and the photos are never committed to Git. Each
// photo goes through the same pipeline as an uploaded photo: auto-rotated,
// metadata (including GPS) dropped, and saved at three widths. iPhone HEIC
// files are converted to JPEG first, because browsers cannot show HEIC.
//
// The script writes no database rows. It saves a manifest (which source file
// became which storage key) next to the photos, and `npm run db:seed` reads
// that manifest to create the core.photo rows, alt text and consent records.
//
// Usage: npm run photos:import
//        npm run photos:import -- "C:\path\to\another\folder"

const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const convertHeic = require('heic-convert');
const storage = require('../src/storage');
const images = require('../src/services/images');

const DEFAULT_SOURCE = path.join(__dirname, '..', 'project-instructions', 'Usable SR&C Resources', 'Solomon Rises materials to share with students');
const MANIFEST_KEY = 'photos/srandc/manifest.json';

// "Water Tank - 1.JPG" -> "water-tank-1". The seed refers to photos by this name.
const MISSING_FOLDER_HELP = (source) => `No photos were imported: there are no photos in
  ${source}

The photos SR&C gave the team are not in Git. To get them:
  1. Ask Jared for the "Usable SR&C Resources" folder.
  2. Put it at  project-instructions/Usable SR&C Resources/
  3. Run  npm run photos:import  again.

The app still runs without them; photos show as gray placeholders.`;

const slugOf = (fileName) => path.parse(fileName).name.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function main() {
  const source = process.argv[2] || DEFAULT_SOURCE;
  // The photos are not in Git, so on a new computer the folder is usually
  // missing. That is an ordinary situation, not a crash: explain and stop.
  let names;
  try {
    names = await fs.readdir(source);
  } catch (err) {
    console.log(MISSING_FOLDER_HELP(source));
    return;
  }
  const files = names.filter((f) => /\.(jpe?g|png|heic|heif|webp)$/i.test(f)).sort();
  if (files.length === 0) {
    console.log(MISSING_FOLDER_HELP(source));
    return;
  }

  const manifest = [];
  for (const file of files) {
    let buffer = await fs.readFile(path.join(source, file));
    // sharp's standard build cannot decode HEIC, so a pure-JavaScript
    // converter turns it into a JPEG that sharp can then resize.
    if (/\.hei[cf]$/i.test(file)) {
      buffer = Buffer.from(await convertHeic({ buffer, format: 'JPEG', quality: 0.92 }));
    }
    await sharp(buffer).metadata(); // throws on a file that is not really an image
    const slug = slugOf(file);
    const fileKey = `photos/srandc/${slug}.jpg`;
    const main = await images.storeVariants(buffer, fileKey);
    manifest.push({ slug, source: file, file_key: fileKey, width: main.info.width, height: main.info.height, size_bytes: main.info.size });
    console.log(`  ${file}  ->  ${fileKey}  (${main.info.width} x ${main.info.height})`);
  }

  await storage.save(MANIFEST_KEY, Buffer.from(JSON.stringify(manifest, null, 2)), 'application/json');
  console.log(`Imported ${manifest.length} photos. Restart the app to see them.`);
  console.log('(Only after a database rebuild: run npm run db:seed too, so the photo records exist.)');
}

main().catch((err) => {
  console.error(`Photo import failed: ${err.message}`);
  process.exitCode = 1;
});
