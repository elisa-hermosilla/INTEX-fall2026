// Starter routes: a placeholder home page and the health check.
// Real public, admin and field app routes get their own files in this folder.

const express = require('express');
const knex = require('../db/knex');

const router = express.Router();

router.get('/', (req, res) => {
  res.render('index', { title: 'Solomon Rise & Care Association' });
});

// Used by the app host (load balancer) and by us to confirm the app can
// reach PostgreSQL. Returns 503 when the database does not answer in time.
router.get('/health', async (req, res) => {
  try {
    await knex.raw('select 1').timeout(3000);
    res.json({ status: 'ok', database: 'ok' });
  } catch (err) {
    console.error(`Health check: database unreachable: ${err.message}`);
    res.status(503).json({ status: 'degraded', database: 'unreachable' });
  }
});

module.exports = router;
