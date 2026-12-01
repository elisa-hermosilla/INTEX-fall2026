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
 * Resizes one image to the three widths and saves them under fileKey.
 * Returns the sharp output of the largest file ({ data, info }). Used by
 * storePhoto and by the photo import script, which stores files without
 * database rows (the seed creates those).
 */
async function storeVariants(buffer, fileKey) {
  let main;
  for (const size of SIZES) {
    const out = await sharp(buffer)
      .rotate() // apply the camera's orientation, then drop the metadata (including GPS)
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }) // logos with transparency get a white background
      .jpeg({ quality: 76, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    await storage.save(variantKey(fileKey, size), out.data, 'image/jpeg');
    if (size === LARGEST) main = out;
  }
  return main;
}

/**
 * Resizes and stores one image and writes its core.photo row.
 * Passing an id (the field app sends the photo's UUID) makes the call
 * idempotent: a repeat upload of the same id returns the existing row and
 * stores nothing new.
 * Throws an Error with .userMessage when the file is not a usable image.
 */
async function storePhoto({ buffer, id = crypto.randomUUID(), entryId = null, source = 'staff', uploadedBy, altText = null }) {
  const existing = await knex('photo').where({ id }).first();
  if (existing && existing.upload_status === 'uploaded') return existing;

  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch {
    const err = new Error('Not an image');
    err.userMessage = 'That file is not an image we can read. Use a JPEG, PNG or WebP photo.';
    throw err;
  }
  if (!['jpeg', 'png', 'webp', 'gif', 'avif', 'heif', 'svg'].includes(meta.format)) {
    const err = new Error(`Unsupported image format ${meta.format}`);
    err.userMessage = 'That image type is not supported. Use a JPEG, PNG or WebP photo.';
    throw err;
  }

  const fileKey = existing ? existing.file_key : newKey(id);
  const main = await storeVariants(buffer, fileKey);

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
  };
  const [saved] = await knex('photo').insert(row).onConflict('id').merge().returning('*');
  return saved;
}

/** The stored bytes for a photo at the nearest available width. */
async function readPhoto(photo, size) {
  const wanted = SIZES.includes(Number(size)) ? Number(size) : 800;
  return storage.get(variantKey(photo.file_key, wanted));
}

module.exports = { storePhoto, storeVariants, readPhoto, variantKey, SIZES };
