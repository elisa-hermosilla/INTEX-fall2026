// Central place for environment settings. Every other module reads from
// here instead of process.env, so a missing value fails in one obvious spot.

// Loads .env in local development. In production there is no .env file and
// the host (Elastic Beanstalk) supplies the variables, so this is a no-op.
require('dotenv').config({ quiet: true });

const nodeEnv = process.env.NODE_ENV || 'development';

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable ${name}. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

module.exports = {
  nodeEnv,
  isProduction: nodeEnv === 'production',
  port: Number(process.env.PORT) || 3000,
  db: {
    url: required('DATABASE_URL'),
    // TLS is on unless explicitly turned off (only a local Postgres needs that).
    ssl: process.env.DATABASE_SSL !== 'false',
    caPath: process.env.DATABASE_CA_PATH || null,
  },
  supabase: {
    url: process.env.SUPABASE_URL || null,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || null,
    secretKey: process.env.SUPABASE_SECRET_KEY || null,
  },
};
