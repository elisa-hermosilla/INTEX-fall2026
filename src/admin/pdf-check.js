// Checking that an uploaded file really is a PDF (v0.4, SEC-14).
//
// Before, a file was accepted when its first four bytes were "%PDF", so a text
// file, a truncated download or a script with that prefix passed. This checks
// the structure a real PDF has, from both ends of the file:
//   - the "%PDF-1.x" or "%PDF-2.x" header at the very start;
//   - "%%EOF" in the last kilobyte (a cut-off upload has none);
//   - a "startxref" number near the end that points inside the file, at a
//     cross-reference table ("xref") or a cross-reference stream (an object);
//   - a document root ("/Root") somewhere in the file;
//   - no active content: JavaScript, launch actions or embedded files, which a
//     public annual report has no reason to contain.
// It is a structural check, not a full parser: objects hidden inside
// compressed object streams are not searched for active content.
// Returns { ok: true } or { ok: false, reason } (a short phrase for a message).

const MAX_TAIL = 2048;

function checkPdf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 64) return { ok: false, reason: 'the file is too small' };
  const head = buffer.subarray(0, 16).toString('latin1');
  if (!/^%PDF-[12]\.\d/.test(head)) return { ok: false, reason: 'it does not start like a PDF' };

  const tail = buffer.subarray(Math.max(0, buffer.length - MAX_TAIL)).toString('latin1');
  if (!/%%EOF\s*$/.test(tail.slice(-1024))) return { ok: false, reason: 'it looks cut off: there is no end marker' };

  const starts = [...tail.matchAll(/startxref\s+(\d+)/g)];
  if (starts.length === 0) return { ok: false, reason: 'it has no index of its objects' };
  const offset = Number(starts[starts.length - 1][1]);
  if (!Number.isSafeInteger(offset) || offset >= buffer.length) return { ok: false, reason: 'its index points outside the file' };
  const at = buffer.subarray(offset, offset + 40).toString('latin1');
  if (!/^\s*(xref|\d+\s+\d+\s+obj)/.test(at)) return { ok: false, reason: 'its index does not lead to a table of objects' };

  const text = buffer.toString('latin1');
  if (!/\/Root\b/.test(text)) return { ok: false, reason: 'it has no document root' };
  if (/\/(JavaScript|JS|Launch|EmbeddedFile)\b/.test(text)) return { ok: false, reason: 'it contains scripts or embedded files, which are not allowed' };
  return { ok: true };
}

module.exports = { checkPdf };
