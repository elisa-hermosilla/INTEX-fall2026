// The one place file-upload forms (multipart) are read.
//
//   const { parseUpload } = require('../middleware/upload');
//   router.post('/thing', parseUpload({ maxFileMb: 12, files: 6 }), handler);
//
// Why one shared reader (v0.4):
//   - Limits. The upload library limits file size by default, but not the
//     number or size of ordinary text fields, so one request could make the
//     server hold hundreds of megabytes in memory (LOAD-03). Every limit is
//     set here, once.
//   - The form token. The CSRF check in security.js cannot read a multipart
//     form's fields, so it hands the check to this module (req.csrfDeferred),
//     which verifies the hidden _csrf field as soon as the body is parsed.
//     The token is therefore a normal hidden field and never in the address.
//
// Files are held in memory just long enough to hand them to the storage
// module; nothing is written to the server's own disk.
//
// A failed upload is reported on the form, not as a crash: the handler finds
// a sentence in req.uploadError and can show it beside the field.

const multer = require('multer');
const { csrfValid, refuseForm } = require('./security');

function parseUpload({ maxFileMb = 12, files = 6, fields = 300, fieldKb = 256, check = null } = {}) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxFileMb * 1024 * 1024,
      files,
      fields, // ordinary form fields
      fieldSize: fieldKb * 1024, // the longest text field (a story body is about 20 KB)
      fieldNameSize: 200,
      parts: files + fields,
    },
  });

  return async function readUpload(req, res, next) {
    // `check` runs BEFORE anything is read, for routes where an outsider
    // should not be able to make the server parse a body at all (the public
    // progress-report link checks its token here).
    if (check) {
      try {
        if ((await check(req, res)) === false) return undefined; // check() has answered
      } catch (err) {
        return next(err);
      }
    }
    return upload.any()(req, res, (err) => {
      req.body = req.body || {};
      req.files = req.files || [];
      if (err) {
        const messages = {
          LIMIT_FILE_SIZE: `That file is too large. The limit is ${maxFileMb} MB.`,
          LIMIT_FILE_COUNT: `Too many files. Send at most ${files}.`,
          LIMIT_FIELD_VALUE: 'One of the text fields is too long.',
          LIMIT_FIELD_COUNT: 'The form has too many fields.',
          LIMIT_PART_COUNT: 'The form has too many parts.',
        };
        // A form that breaks the field limits is not one of ours: refuse it.
        if (['LIMIT_FIELD_VALUE', 'LIMIT_FIELD_COUNT', 'LIMIT_PART_COUNT', 'LIMIT_FIELD_KEY'].includes(err.code)) {
          return res.status(413).render('error', { title: 'Too large', heading: 'That form is too large', message: 'The form could not be accepted because it holds too much. Shorten the text or send fewer files, then try again.' });
        }
        req.uploadError = messages[err.code] || 'The upload did not work. Please try again.';
      }
      if (req.csrfDeferred) {
        req.csrfDeferred = false;
        if (!csrfValid(req)) return refuseForm(res);
      }
      return next();
    });
  };
}

module.exports = { parseUpload };
