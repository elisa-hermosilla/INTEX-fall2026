// Every image and document is served through the app, never straight from
// storage. That lets each request re-check consent, hidden status and
// publication, so a withdrawn or hidden photo stops loading immediately.

const express = require('express');
const knex = require('../db/knex');
const storage = require('../storage');
const images = require('../services/images');
const { toId } = require('../validation');

const router = express.Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// GET /media/<photo uuid>/<400|800|1600>
router.get('/media/:id/:size', async (req, res) => {
  const { id, size } = req.params;
  if (!UUID.test(id)) return res.sendStatus(404);

  const photo = await knex('photo').where({ id }).first();
  if (!photo) return res.sendStatus(404);

  // Public visitors only get photos the consent view allows. Signed-in staff
  // can also see unpublished photos (for review), and a field worker can see
  // their own uploads.
  const isPublic = Boolean(await knex('v_publishable_photo').where({ id }).first('id'));
  const isStaff = req.user && (req.user.hasAdminAccess || req.user.id === photo.uploaded_by);
  if (!isPublic && !isStaff) return res.sendStatus(404);

  const data = await images.readPhoto(photo, size);
  if (!data) return res.sendStatus(404);

  // "no-cache" means the browser may keep a copy but must ask us before
  // using it. The ETag makes that check a tiny 304 response.
  res.set({
    'Content-Type': 'image/jpeg',
    'Cache-Control': isPublic ? 'public, no-cache' : 'private, no-cache',
    ETag: `"${id}-${size}"`,
  });
  if (req.fresh) return res.sendStatus(304);
  return res.send(data);
});

// GET /documents/<id>/file  - accountability documents (PDF)
router.get('/documents/:id/file', async (req, res) => {
  const id = toId(req.params.id);
  if (id === null) return res.sendStatus(404);
  const doc = await knex('document').where({ id }).first();
  if (!doc) return res.sendStatus(404);

  // Not public before its published date (v0.4, PUB-06), so a future-dated file cannot be fetched by its address either.
  const isPublished = doc.published_at && new Date(doc.published_at) <= new Date() && !doc.archived_at;
  if (!isPublished && !(req.user && req.user.hasAdminAccess)) return res.sendStatus(404);

  const data = await storage.get(doc.file_key);
  if (!data) return res.sendStatus(404);
  const name = doc.title.replace(/[^a-zA-Z0-9 _-]/g, '').trim() || 'document';
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${name}.pdf"`,
    'Cache-Control': 'no-cache',
  });
  return res.send(data);
});

module.exports = router;
