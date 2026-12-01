// Placeholder dashboard, replaced in the field review phase.
const express = require('express');

const router = express.Router();

router.get('/', (req, res) => {
  res.render('admin/dashboard', { title: 'Dashboard', section: 'dashboard' });
});

module.exports = router;
