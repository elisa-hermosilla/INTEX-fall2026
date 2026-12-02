// Image handling: every uploaded photo is auto-rotated, resized and
// compressed with sharp into three widths, then saved through the storage
// module. Pages pick a width with srcset, which keeps first loads small on
// slow connections.

const crypto = require('node:crypto');
const sharp = require('sharp');
const knex = require('../db/knex');
const storage = require('../storage');

const SIZES = [400, 800, 1600]; // long-edge limits in pixels
const LARGEST = 1600;

// What counts as a photo (v0.4): JPEG, PNG, WebP and HEIC (iPhones). The
// type is read from the file's own bytes, never from its name. Not accepted:
// SVG (it is a program for drawing, and a 2 KB file could keep the server
// busy for seconds), GIF and AVIF.
const ACCEPTED = ['jpeg', 'png', 'webp', 'heif'];
const NOT_A_PHOTO = 'That file is not a photo we can read. Use a JPEG, PNG, WebP or HEIC photo.';

// The largest picture that will be decoded: 50 megapixels, above any phone
// camera. A tiny file can claim enormous dimensions (16,000 x 16,000 pixels
// in 776 KB) and would need hundreds of megabytes of memory to open.
const MAX_PIXELS = 50 * 1000 * 1000;

// At most two images are processed at the same time; others wait their turn.
// Resizing is the most memory-hungry thing this app does, and several large
// uploads arriving together used to take the server to a gigabyte.
const MAX_AT_ONCE = 2;
let running = 0;
const waiting = [];
async function limited(work) {
  if (running >= MAX_AT_ONCE) await new Promise((resolve) => { waiting.push(resolve); });
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    const next = waiting.shift();
    if (next) next();
  }
}

function userError(message, cause) {
  const err = new Error(cause ? `${message} (${cause.message})` : message);
  err.userMessage = message;
  return err;
}

// "photos/2026/12/<uuid>.jpg" is the 1600 px file and the value stored in
// core.photo.file_key; the smaller files add a suffix.
function variantKey(fileKey, size) {
  return size === LARGEST ? fileKey : fileKey.replace(/\.jpg$/, `_${size}.jpg`);
}

function newKey(id, date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `photos/${y}/${m}/${id}.jpg`;
}

/**
 * Checks that the bytes are an accepted photo and returns a buffer sharp can
 * decode (HEIC is converted to JPEG first: sharp's standard build cannot read
 * it). Throws an Error with .userMessage otherwise.
 */
async function readable(buffer) {
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: MAX_PIXELS }).metadata();
  } catch (err) {
    throw userError(/pixel limit/i.test(String(err.message)) ? 'That picture is too large (over 50 megapixels). Send a smaller one.' : NOT_A_PHOTO, err);
  }
  if (!ACCEPTED.includes(meta.format)) throw userError(NOT_A_PHOTO);
  if ((meta.width || 0) * (meta.height || 0) > MAX_PIXELS) throw userError('That picture is too large (over 50 megapixels). Send a smaller one.');
  if (meta.format !== 'heif') return buffer;
  try {
    // Loaded only when needed: it is a large pure-JavaScript decoder.
    const convert = require('heic-convert');
    return Buffer.from(await convert({ buffer, format: 'JPEG', quality: 0.92 }));
  } catch (err) {
    throw userError(NOT_A_PHOTO, err);
  }
}

/**
 * Resizes one image to the three widths and saves them under fileKey.
 * Returns the sharp output of the largest file ({ data, info }). Used by
 * storePhoto and by the photo import script, which stores files without
 * database rows (the seed creates those).
 * A file that starts like a photo but cannot be decoded all the way through
 * (cut off during upload) is reported as "not a photo", not as a crash.
 */
async function storeVariants(buffer, fileKey) {
  return limited(async () => {
    const outputs = [];
    try {
      for (const size of SIZES) {
        const out = await sharp(buffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
          .rotate() // apply the camera's orientation, then drop the metadata (including GPS)
          .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#ffffff' }) // logos with transparency get a white background
          .jpeg({ quality: 76, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });
        outputs.push([size, out]);
      }
    } catch (err) {
      throw userError('That photo is damaged and could not be read. Take or choose it again.', err);
    }
    // Nothing is stored until every size was made, so a damaged file leaves no half-saved photo.
    let main;
    for (const [size, out] of outputs) {
      await storage.save(variantKey(fileKey, size), out.data, 'image/jpeg');
      if (size === LARGEST) main = out;
    }
    return main;
  });
}

/**
 * Resizes and stores one image and writes its core.photo row.
 * Passing an id (the field app sends the photo's UUID) makes the call
 * idempotent: a repeat upload of the same id returns the existing row and
 * stores nothing new.
 *
 * An existing photo is only ever returned or completed for the SAME entry
 * (or, for staff uploads, when both have no entry). Asking for another
 * entry's photo id throws an error with .code = 'NOT_YOURS': before v0.4 this
 * returned the other photo, which let a field worker attach their own people
 * to any public photo and so take it off the site (SEC-01).
 *
 * needsReview marks a photo that arrived after its entry was approved: it is
 * not public until a reviewer accepts it (SEC-02).
 *
 * Throws an Error with .userMessage when the file is not a usable image.
 */
async function storePhoto({ buffer, id = crypto.randomUUID(), entryId = null, source = 'staff', uploadedBy, altText = null, needsReview = false }) {
  const existing = await knex('photo').where({ id }).first();
  if (existing && (existing.entry_id || null) !== (entryId || null)) {
    const err = new Error('That photo id belongs to another entry');
    err.code = 'NOT_YOURS';
    throw err;
  }
  if (existing && existing.upload_status === 'uploaded') return Object.assign(existing, { alreadyStored: true });

  const usable = await readable(buffer);
  const fileKey = existing ? existing.file_key : newKey(id);
  const main = await storeVariants(usable, fileKey);

  const row = {
    id,
    entry_id: entryId,
    source,
    file_key: fileKey,
    mime_type: 'image/jpeg',
    size_bytes: main.info.size,
    width: main.info.width,
    height: main.info.height,
    alt_text: altText,
    upload_status: 'uploaded',
    uploaded_by: uploadedBy,
    uploaded_at: knex.fn.now(),
    needs_review: needsReview,
  };
  // The row may only be completed when it still belongs to this entry (a
  // second check inside the statement, in case two uploads race).
  const [saved] = await knex('photo')
    .insert(row)
    .onConflict('id')
    .merge()
    .whereRaw('photo.entry_id is not distinct from ?', [entryId])
    .returning('*');
  if (!saved) {
    const err = new Error('That photo id belongs to another entry');
    err.code = 'NOT_YOURS';
    throw err;
  }
  return saved;
}

/** The stored bytes for a photo at the nearest available width. Unknown sizes are "not found". */
async function readPhoto(photo, size) {
  if (!SIZES.includes(Number(size)) || String(Number(size)) !== String(size)) return null;
  return storage.get(variantKey(photo.file_key, Number(size)));
}

module.exports = { storePhoto, storeVariants, readPhoto, readable, variantKey, SIZES, MAX_PIXELS };
