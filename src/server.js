// Entry point: starts the HTTP server. All Express setup lives in app.js.

const config = require('./config');
const app = require('./app');
const knex = require('./db/knex');

const server = app.listen(config.port, () => {
  console.log(`SRCA app listening on http://localhost:${config.port} (${config.nodeEnv})`);
});

// Close the server and the database pool cleanly when the host stops the app.
function shutdown() {
  server.close(() => {
    knex.destroy().finally(() => process.exit(0));
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
