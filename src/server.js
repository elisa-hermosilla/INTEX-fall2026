// Entry point: starts the HTTP server. All Express setup lives in app.js.

const os = require('node:os');
const config = require('./config');
const app = require('./app');
const knex = require('./db/knex');

// The computer's addresses on the local network (Wi-Fi or cable), so a phone
// on the same network can open the app while it runs on a laptop.
function networkAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((net) => net && net.family === 'IPv4' && !net.internal)
    .map((net) => net.address);
}

// Listen on every network interface (0.0.0.0), not only localhost. On AWS the
// load balancer reaches the app this way too.
const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`SR&C app is running (${config.nodeEnv})`);
  console.log(`  On this computer:   http://localhost:${config.port}`);
  for (const address of networkAddresses()) {
    console.log(`  On your network:    http://${address}:${config.port}`);
  }
});

// Close the server and the database pool cleanly when the host stops the app.
function shutdown() {
  server.close(() => {
    knex.destroy().finally(() => process.exit(0));
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
