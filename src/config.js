// Central place for environment settings. Every other module reads from
// here instead of process.env, so a missing value fails in one obvious spot
// and the same code runs locally and on AWS with only config changes.

// Loads .env in local development. In production there is no .env file and
// the host (Elastic Beanstalk) supplies the variables, so this is a no-op.
require('dotenv').config({ quiet: true });

const path = require('node:path');

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable ${name}. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

// Picks one of a fixed set of values, so a typo in .env fails at startup
// instead of silently choosing the wrong backend.
function oneOf(name, allowed, fallback) {
  const value = process.env[name] || fallback;
  if (!allowed.includes(value)) {
    throw new Error(`${name} must be one of: ${allowed.join(', ')} (got "${value}")`);
  }
  return value;
}

const port = Number(process.env.PORT) || 3000;

// A fixed development secret keeps local sessions alive across restarts.
// Production must set its own.
const sessionSecret = isProduction ? required('SESSION_SECRET') : process.env.SESSION_SECRET || 'dev-only-secret-change-me';

// EMAIL_FROM is a bare address since v0.3. Older .env files hold the
// "Name <address>" form, so that is still understood: the address is taken
// from inside the angle brackets and the name is used unless
// EMAIL_FROM_NAME says otherwise.
function parseFrom(value) {
  const match = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+)>\s*$/.exec(value || '');
  if (match) return { name: match[1].trim() || null, address: match[2] };
  return { name: null, address: (value || '').trim() || 'no-reply@example.org' };
}
const emailFrom = parseFrom(process.env.EMAIL_FROM);

module.exports = {
  nodeEnv,
  isProduction,
  port,
  // Used to build links in emails (invites, unsubscribe, progress reports).
  appBaseUrl: (process.env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  sessionSecret,
  db: {
    url: required('DATABASE_URL'),
    // TLS is on unless explicitly turned off (only a local Postgres needs that).
    ssl: process.env.DATABASE_SSL !== 'false',
    caPath: process.env.DATABASE_CA_PATH || null,
    // Connections this app process may open. Keep it small on the Supabase
    // session pooler, which allows only a few connections in total.
    poolMax: Number(process.env.DB_POOL_MAX) || 10,
  },
  storage: {
    mode: oneOf('STORAGE_MODE', ['disk', 's3'], 'disk'),
    diskDir: path.resolve(process.env.STORAGE_DIR || './storage'),
    s3Bucket: process.env.S3_BUCKET || null,
  },
  email: {
    mode: oneOf('EMAIL_MODE', ['dev', 'ses'], 'dev'),
    // The address and the name people see are separate settings, so the
    // email module can build a correctly quoted "Name" <address> itself.
    from: emailFrom.address,
    fromName: process.env.EMAIL_FROM_NAME || emailFrom.name || 'Solomon Rise & Care Association',
    // Where replies go, when that is not the From address (for example a
    // no-reply sender with the office inbox for replies). Optional.
    replyTo: process.env.EMAIL_REPLY_TO || null,
  },
  ai: {
    mode: oneOf('AI_MODE', ['mock', 'claude'], 'mock'),
    apiKey: process.env.ANTHROPIC_API_KEY || null,
    model: process.env.AI_MODEL || 'claude-haiku-5-5',
  },
  aws: {
    region: process.env.AWS_REGION || 'us-east-1',
  },
  exchangeRate: {
    // Free, no-key API that includes the Solomon Islands dollar (SBD).
    url: process.env.EXCHANGE_RATE_URL || 'https://open.er-api.com/v6/latest/SBD',
  },
  supabase: {
    url: process.env.SUPABASE_URL || null,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || null,
    secretKey: process.env.SUPABASE_SECRET_KEY || null,
  },
};
