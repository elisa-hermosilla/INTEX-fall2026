// Shared pieces for the Site management and Stories editors: file uploads,
// the list of photos staff may choose, and reading/validating an edit form
// into a content snapshot (see src/services/content.js for the snapshot shape).

const { parseUpload } = require('../middleware/upload');
const knex = require('../db/knex');
const images = require('../services/images');
const content = require('../services/content');
const validation = require('../validation');

const MAX_UPLOAD_MB = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Reads a multipart form through the shared upload reader, which sets every
// size limit and checks the form token (src/middleware/upload.js). A failed
// upload is reported on the form (req.uploadError), not as a crash.
const uploads = parseUpload({ maxFileMb: MAX_UPLOAD_MB, files: 6 });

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
 * defs:    [{ name, label, type, required, max, format }] where type is
 *          text | markdown | slug | photo | list | checkbox
 *          and format (optional, for text) is 'email' or 'phone'
 * current: the snapshot being edited (used to keep an unchanged photo)
 * Returns { data, errors, droppedUploads } with errors as { fieldName: message }.
 * droppedUploads lists photo fields whose chosen file was NOT stored because
 * the form had other problems (see readPhoto).
 */
async function readFields(defs, req, current, { allowedPhotos = null } = {}) {
  const body = req.body || {};
  const data = {};
  const errors = {};
  const droppedUploads = [];
  if (req.uploadError) errors._upload = req.uploadError;

  // Everything except photos first. A photo picked from the computer is stored
  // (resized, saved as a row) the moment it is read, so it must be read only
  // once the rest of the form is known to be good: a failed save used to leave
  // an unused photo behind every time (SITE-09).
  for (const def of defs.filter((d) => d.type !== 'photo')) {
    const raw = body[`f_${def.name}`];
    if (def.type === 'checkbox') {
      data[def.name] = raw === '1';
    } else if (def.type === 'list') {
      // A field sent as f_x[a]=... arrives as an object: plain text only (ERR-04).
      if (raw !== undefined && typeof raw !== 'string') {
        errors[def.name] = `Enter ${def.label.toLowerCase()} as plain text.`;
        data[def.name] = [];
        continue;
      }
      const lines = validation.stripControl(raw || '').split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.some((l) => validation.length(l) > (def.max || 300))) errors[def.name] = `Keep each line of ${def.label.toLowerCase()} under ${def.max || 300} characters.`;
      if (def.required && lines.length === 0) errors[def.name] = `Enter at least one line for ${def.label.toLowerCase()}.`;
      data[def.name] = lines;
    } else {
      // text, slug, markdown. Over-long text is refused, never cut (ERR-05).
      const checked = validation.text(raw, { max: def.max, required: def.required, label: def.label.toLowerCase(), multiline: def.type === 'markdown' });
      let value = checked.value;
      if (def.type === 'slug') value = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (checked.error) errors[def.name] = checked.error;
      else if (value && def.format === 'email' && !validation.isEmail(value)) errors[def.name] = `Enter ${def.label.toLowerCase()} as an address that can receive mail, for example office@example.org.`;
      else if (value && def.format === 'phone' && !isPhone(value)) errors[def.name] = `Enter ${def.label.toLowerCase()} as a phone number, for example +677 715 0132.`;
      data[def.name] = value;
    }
  }

  const photosOk = Object.keys(errors).length === 0;
  for (const def of defs.filter((d) => d.type === 'photo')) {
    data[def.name] = await readPhoto(def, req, current[def.name], errors, allowedPhotos, photosOk, droppedUploads);
  }
  return { data, errors, droppedUploads };
}

// A phone number as people write it: optional +, digits, spaces, hyphens,
// dots and brackets, with 7 to 15 digits in all.
function isPhone(value) {
  if (!/^\+?[0-9][0-9 ().-]*$/.test(value)) return false;
  const digits = value.replace(/\D/g, '').length;
  return digits >= 7 && digits <= 15;
}

async function readPhoto(def, req, currentValue, errors, allowedPhotos, mayStore = true, droppedUploads = []) {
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
    } else if (!mayStore) {
      // The form has other problems, so nothing is saved and the file is not
      // stored. A browser cannot keep a chosen file across a reload, so say so.
      droppedUploads.push(def.name);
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

module.exports = { uploads, photoOptions, readFields, isPhone, MAX_UPLOAD_MB };
