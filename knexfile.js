// The Knex CLI looks for this file. It re-exports the app's own database
// config so migrations and the running app can never drift apart.
module.exports = require('./src/db/config');
