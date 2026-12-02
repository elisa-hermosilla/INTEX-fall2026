// What search engines and browsers ask for without being linked to (PUB-06):
//   /robots.txt     which parts of the site are not for crawlers, and where the sitemap is
//   /sitemap.xml    every public page, built from what is public right now
//   /favicon.ico    the site icon (browsers ask for this address on their own)
// All three used to answer with the "Page not found" page.
//
// Addresses in the sitemap use APP_BASE_URL (config.appBaseUrl), never the
// Host header the visitor sent, so a made-up Host cannot put another site's
// name into it.

const path = require('node:path');
const express = require('express');
const config = require('../../config');
const q = require('../../db/queries/public');
const knex = require('../../db/knex');
const { escapeHtml } = require('../../view-helpers');

const router = express.Router();

router.get('/robots.txt', (req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.type('text/plain').send(
    [
      'User-agent: *',
      'Allow: /',
      // Staff tools and private pages are not for search engines.
      'Disallow: /admin',
      'Disallow: /app/',
      'Disallow: /sign-in',
      'Disallow: /sign-out',
      'Disallow: /forgot-password',
      'Disallow: /reset-password/',
      'Disallow: /invite/',
      'Disallow: /unsubscribe/',
      'Disallow: /university-projects/report/',
      `Sitemap: ${config.appBaseUrl}/sitemap.xml`,
      '',
    ].join('\n')
  );
});

// The site's fixed pages, in the order they appear in the menu.
const FIXED = ['/', '/about', '/get-involved', '/contact', '/impact', '/stories', '/projects', '/projects?tab=businesses', '/documents', '/university-projects', '/privacy'];

router.get('/sitemap.xml', async (req, res) => {
  const [pillars, businesses, stories, problems] = await Promise.all([
    q.pillars(),
    q.businesses(),
    // Only the address names and dates: a sitemap does not need the story text.
    knex('v_public_story').select('id', 'slug', 'published_at').orderBy('published_at', 'desc').limit(5000),
    q.openProblems(),
  ]);
  const entries = [
    ...FIXED.map((p) => ({ loc: p })),
    ...pillars.map((p) => ({ loc: `/pillars/${p.slug}` })),
    ...businesses.map((b) => ({ loc: `/businesses/${encodeURIComponent(b.slug)}` })),
    ...stories.map((s) => ({ loc: `/stories/${/^[0-9]+$/.test(s.slug) ? s.id : encodeURIComponent(s.slug)}`, lastmod: new Date(s.published_at).toISOString().slice(0, 10) })),
    ...problems.map((p) => ({ loc: `/university-projects/${p.id}` })),
  ];
  const body = entries
    .map((e) => `  <url><loc>${escapeHtml(config.appBaseUrl + (e.loc === '/' ? '' : e.loc))}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ''}</url>`)
    .join('\n');
  res.set('Cache-Control', 'public, max-age=3600');
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`);
});

router.get('/favicon.ico', (req, res, next) => {
  // "root" (not a joined path) so a project folder with a dot in its path, such as a
  // git worktree under .claude, is not refused as a hidden file.
  res.sendFile('brand/favicon.ico', { root: path.join(__dirname, '..', '..', '..', 'public'), maxAge: '7d' }, (err) => {
    if (err) next(err);
  });
});

module.exports = router;
