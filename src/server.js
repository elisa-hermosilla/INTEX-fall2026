// Entry point: starts the HTTP server. All Express setup lives in app.js.

const os = require('node:os');
const config = require('./config');
const app = require('./app');
const knex = require('./db/knex');
const inquiries = require('./services/inquiries');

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

// Inquiry follow-ups that were cut off by a restart (v0.4, LOAD-13): look for
// them shortly after start and then every 10 minutes. unref() means these
// timers never keep the process alive on their own.
const RECOVER_EVERY_MS = 10 * 60 * 1000;
const recover = () => inquiries.recoverMissed().catch((err) => console.error(`Inquiry recovery failed: ${err.message}`));
const firstRecovery = setTimeout(recover, 15 * 1000);
const laterRecovery = setInterval(recover, RECOVER_EVERY_MS);
firstRecovery.unref();
laterRecovery.unref();

// Close the server and the database pool cleanly when the host stops the app.
// Follow-ups for inquiries that just arrived (triage, auto-reply, owner) are
// given up to 20 seconds to finish first, so a deploy does not cut them off.
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  clearTimeout(firstRecovery);
  clearInterval(laterRecovery);
  server.close(async () => {
    await inquiries.settle(20000);
    knex.destroy().finally(() => process.exit(0));
  });
  // Open keep-alive connections would otherwise hold server.close() back.
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
