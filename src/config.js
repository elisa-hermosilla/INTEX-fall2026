// Central place for environment settings. Every other module reads from
// here instead of process.env, so a missing value fails in one obvious spot
// and the same code runs locally and on AWS with only config changes.

// Loads .env in local development. In production there is no .env file and
// the host (Elastic Beanstalk) supplies the variables, so this is a no-op.
require('dotenv').config({ quiet: true });

const path = require('node:path');

// Every setting is checked here, at startup. A misspelled value stops the
// app with a clear message instead of quietly meaning something else (v0.4:
// "NODE_ENV=prod" used to start in development mode, with error pages that
// print SQL and cookies that are not marked secure).
const DEV_SECRET = 'dev-only-secret-change-me';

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

/** A whole number setting, or the fallback when it is not set. */
function integer(name, fallback, { min = 0, max = 65535 } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^[0-9]+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max} (got "${raw}")`);
  }
  return Number(raw);
}

/** A true/false setting in any letter case, or the fallback when it is not set. */
function bool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (/^true$/i.test(raw)) return true;
  if (/^false$/i.test(raw)) return false;
  throw new Error(`${name} must be true or false (got "${raw}")`);
}

const nodeEnv = oneOf('NODE_ENV', ['development', 'test', 'production'], 'development');
const isProduction = nodeEnv === 'production';

const port = integer('PORT', 3000, { min: 1 });

// A fixed development secret keeps local sessions alive across restarts.
// Production must set its own, long enough to be unguessable: it signs
// session cookies, form tokens and unsubscribe links.
const sessionSecret = isProduction ? required('SESSION_SECRET') : process.env.SESSION_SECRET || DEV_SECRET;
if (isProduction && (sessionSecret === DEV_SECRET || sessionSecret.length < 32)) {
  throw new Error('SESSION_SECRET must be a random string of at least 32 characters in production. Make one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"');
}

// The time zone dates and times are shown in (admin site, emails, CSV).
// SR&C's office staff work in US Mountain time.
const displayTimeZone = process.env.DISPLAY_TIMEZONE || 'America/Denver';
try {
  new Intl.DateTimeFormat('en-US', { timeZone: displayTimeZone });
} catch {
  throw new Error(`DISPLAY_TIMEZONE must be a time zone name such as America/Denver or Pacific/Guadalcanal (got "${displayTimeZone}")`);
}

const storageMode = oneOf('STORAGE_MODE', ['disk', 's3'], 'disk');
if (storageMode === 's3' && !process.env.S3_BUCKET) throw new Error('STORAGE_MODE=s3 needs S3_BUCKET (the bucket name).');

// v0.6: with AI_MODE=claude the key is checked at start. On AWS (Dec 2) the
// key setting held JSON text instead of the key; the app started normally and
// every AI call failed with "Invalid bearer token", which nobody saw. A wrong
// value now stops the start with a message that names the setting. The value
// itself is never printed.
const aiMode = oneOf('AI_MODE', ['mock', 'claude'], 'mock');
const aiKey = process.env.ANTHROPIC_API_KEY || '';
if (aiMode === 'claude') {
  if (!aiKey) throw new Error('AI_MODE=claude needs ANTHROPIC_API_KEY (the Anthropic API key). Set the key, or set AI_MODE=mock.');
  if (/[\s"']/.test(aiKey)) throw new Error('ANTHROPIC_API_KEY has a space, a line break or a quote mark in it. Paste only the key itself.');
  if (!aiKey.startsWith('sk-ant-')) throw new Error('ANTHROPIC_API_KEY does not look like an Anthropic API key (it should start with "sk-ant-"). If it comes from a secrets store, the secret must hold only the key as plain text, not JSON.');
}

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
  displayTimeZone,
  // How many proxies sit between visitors and this app. The app believes the
  // X-Forwarded-For and X-Forwarded-Proto headers of exactly that many hops.
  // 0 = none (a laptop): the headers are ignored, so nobody can fake their
  // address to get around the rate limits. 1 = one load balancer (Elastic
  // Beanstalk). Raise it only if another proxy or CDN is put in front.
  trustProxy: integer('TRUST_PROXY', isProduction ? 1 : 0, { max: 10 }),
  // Used to build links in emails (invites, unsubscribe, progress reports).
  appBaseUrl: (process.env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  sessionSecret,
  db: {
    url: required('DATABASE_URL'),
    // TLS is on unless explicitly turned off (only a local Postgres needs that).
    ssl: bool('DATABASE_SSL', true),
    caPath: process.env.DATABASE_CA_PATH || null,
    // Connections this app process may open. Keep it small on the Supabase
    // session pooler, which allows only a few connections in total.
    poolMax: integer('DB_POOL_MAX', 10, { min: 1, max: 100 }),
  },
  storage: {
    mode: storageMode,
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
    mode: aiMode,
    apiKey: aiKey || null,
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
