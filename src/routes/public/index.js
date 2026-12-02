// Public site routes. Each file below owns one part of the site.

const express = require('express');

const router = express.Router();

router.use(require('./seo')); // robots.txt, sitemap.xml, favicon.ico
router.use(require('./pages')); // hub pages and detail pages
router.use(require('./info')); // the pages under Info: impact, stories, projects, documents, university projects
router.use(require('./forms')); // inquiry form and contact quick message
router.use(require('./university')); // university project pages, apply form, progress reports
router.use(require('./updates')); // donor update unsubscribe links

module.exports = router;
