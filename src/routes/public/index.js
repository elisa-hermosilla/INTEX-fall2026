// Placeholder public routes, replaced in the public site phase.
const express = require('express');

const router = express.Router();

router.get('/', (req, res) => {
  res.render('public/home', { title: 'Solomon Rise & Care Association' });
});

module.exports = router;
