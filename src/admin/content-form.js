// Shared pieces for the Site management and Stories editors: file uploads,
// the list of photos staff may choose, and reading/validating an edit form
// into a content snapshot (see src/services/content.js for the snapshot shape).

const multer = require('multer');
const knex = require('../db/knex');
const images = require('../services/images');
const content = require('../services/content');

const MAX_UPLOAD_MB = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Files are held in memory just long enough to hand them to the storage
// module; nothing is written to the server's own disk.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 6 } });

/** Parses a multipart form. A failed upload is reported on the form, not as a crash. */
function uploads(req, res, next) {
  upload.any()(req, res, (err) => {
    if (err) req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? `That file is too large. The limit is ${MAX_UPLOAD_MB} MB.` : 'The upload did not work. Please try again.';
    req.body = req.body || {};
    req.files = req.files || [];
    next();
  });
}

/**
 * Photos staff may put on public pages: only those the consent view allows
 * (uploaded, not hidden, approved entry or staff upload, everyone consented).
 */
async function photoOptions({ entryId = null, limit = 36 } = {}) {
  const q = knex('v_publishable_photo as ph')
    .leftJoin('field_entry as e', 'e.id', 'ph.entry_id')
    .leftJoin('project as p', 'p.id', 'e.project_id')
    .orderBy('ph.created_at', 'desc')
    .limit(limit)
    .select('ph.id', 'ph.alt_text', 'ph.source', 'p.name as project_name');
  if (entryId) q.where('ph.entry_id', entryId);
  return q;
}

/**
 * Reads the submitted form into a snapshot and checks it.
 * defs:    [{ name, label, type, required, max }] where type is
 *          text | markdown | slug | photo | list | checkbox
 * current: the snapshot being edited (used to keep an unchanged photo)
 * Returns { data, errors } with errors as { fieldName: message }.
 */
async function readFields(defs, req, current, { allowedPhotos = null } = {}) {
  const body = req.body || {};
  const data = {};
  const errors = {};
  if (req.uploadError) errors._upload = req.uploadError;

  for (const def of defs) {
    const raw = body[`f_${def.name}`];
    if (def.type === 'checkbox') {
      data[def.name] = raw === '1';
    } else if (def.type === 'list') {
      const lines = String(raw || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.some((l) => l.length > (def.max || 300))) errors[def.name] = `Keep each line of ${def.label.toLowerCase()} under ${def.max || 300} characters.`;
      if (def.required && lines.length === 0) errors[def.name] = `Enter at least one line for ${def.label.toLowerCase()}.`;
      data[def.name] = lines;
    } else if (def.type === 'photo') {
      data[def.name] = await readPhoto(def, req, current[def.name], errors, allowedPhotos);
    } else {
      let value = String(raw === undefined ? '' : raw).replace(/\r\n/g, '\n').trim();
      if (def.type === 'slug') value = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (def.required && !value) errors[def.name] = `Enter ${def.label.toLowerCase()}.`;
      else if (def.max && value.length > def.max) errors[def.name] = `Keep ${def.label.toLowerCase()} under ${def.max} characters.`;
      data[def.name] = value;
    }
  }
  return { data, errors };
}

async function readPhoto(def, req, currentValue, errors, allowedPhotos) {
  const body = req.body;
  const now = content.isPhoto(currentValue) ? currentValue : content.photoValue(null, '');
  const alt = String(body[`${def.name}_alt`] || '').trim().slice(0, 255);
  // "keep" means the photo the form was showing. After a validation error
  // that can be a photo uploaded on the previous try, carried in a hidden field.
  let choice = String(body[`${def.name}_id`] || 'keep');
  if (choice === 'keep' && UUID.test(String(body[`${def.name}_current`] || ''))) choice = body[`${def.name}_current`];
  const file = def.allowUpload === false ? null : req.files.find((f) => f.fieldname === `${def.name}_upload`);
  let photoId = now.photo_id;

  if (file && file.size > 0) {
    if (!alt) {
      errors[def.name] = `Describe the new ${def.label.toLowerCase()} in the alt text box, then choose the file again.`;
    } else {
      try {
        // Resized and compressed on upload, like every other photo.
        const saved = await images.storePhoto({ buffer: file.buffer, source: 'staff', uploadedBy: req.user.id, altText: alt });
        photoId = saved.id;
      } catch (err) {
        if (!err.userMessage) throw err;
        errors[def.name] = err.userMessage;
      }
    }
  } else if (choice === 'none') {
    photoId = null;
  } else if (choice !== 'keep' && choice !== now.photo_id) {
    // Only photos with consent can be chosen: check against the allowed list.
    const allowed = allowedPhotos || (await photoOptions({ limit: 500 })).map((p) => p.id);
    if (UUID.test(choice) && allowed.includes(choice)) photoId = choice;
    else errors[def.name] = 'That photo cannot be used. Choose one from the list.';
  }

  if (def.required && !photoId && !errors[def.name]) errors[def.name] = `Choose ${def.label.toLowerCase()}.`;
  if (photoId && !alt && !errors[def.name]) errors[def.name] = `Add alt text that describes ${def.label.toLowerCase()} for people who cannot see it.`;
  return content.photoValue(photoId, photoId ? alt : '');
}

module.exports = { uploads, photoOptions, readFields, MAX_UPLOAD_MB };
