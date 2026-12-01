// The single Knex instance (and connection pool) for the app process.
// Require this file wherever a query is needed; do not call knex() elsewhere.
const knex = require('knex');
const dbConfig = require('./config');

module.exports = knex(dbConfig);
