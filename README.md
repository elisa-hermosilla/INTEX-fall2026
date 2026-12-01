# INTEX-fall2026

Web app for Solomon Rise & Care Association (SRCA): a public site, an admin site for staff, and an offline-first field app. BYU INTEX, Fall 2026.

This is the starter setup. The site itself has not been built yet.

## Stack

Node.js 24, Express 5, server-rendered EJS, plain CSS, vanilla browser JavaScript, Knex with the `pg` driver, PostgreSQL (Supabase for development, Amazon RDS for production).

## Getting started

1. Install Node.js 24.
2. Install packages:
   ```
   npm install
   ```
3. Copy `.env.example` to `.env` and fill it in. Ask a teammate for the database connection string. Never commit `.env`.
4. Check that you can reach the database:
   ```
   npm run db:check
   ```
5. Start the app:
   ```
   npm run dev
   ```
   Open http://localhost:3000. The health check is at http://localhost:3000/health.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the app and restarts it when a file changes |
| `npm start` | Starts the app (used in production) |
| `npm run db:check` | Read-only: lists tables and views per schema and a few row counts |
| `npm run db:setup` | **Wipes and rebuilds** the database from `db/srandc_database.sql` |
| `npm run migrate` | Applies Knex migrations in `src/db/migrations/` |
| `npm run migrate:make -- name` | Creates a new migration file |

`db:setup` drops every SR&C schema before recreating it, so everyone sharing the development database loses their data. Tell the team before running it. It refuses to run when `NODE_ENV=production`.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `PORT` | Port the app listens on (default 3000) |
| `NODE_ENV` | `development` or `production` |
| `DATABASE_URL` | Postgres connection string. Dev: Supabase > Connect > Connection string > Session pooler |
| `DATABASE_SSL` | `true` for Supabase and RDS, `false` only for a local Postgres |
| `DATABASE_CA_PATH` | Optional CA bundle path. When set, the server certificate is verified (use for RDS) |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | Supabase API settings, not used by the code yet |

## Folder layout

```
db/srandc_database.sql   SQL script that creates and populates the database
src/server.js            Starts the HTTP server
src/app.js               Express configuration
src/config.js            Reads environment variables
src/routes/              Route files
src/db/                  Knex config, the shared Knex instance, setup and check scripts, migrations
views/                   EJS page templates; shared pieces in views/partials/
public/                  Static files: css/, js/
```

## Database

`db/srandc_database.sql` creates six schemas (`core`, `field`, `crm`, `cms`, `uni`, `report`) with 55 tables, 12 reporting views and starter data. Table names are unique across schemas and the Knex `searchPath` lists every schema, so queries use bare table names such as `knex('contact')`.

The SQL script is the baseline. Later schema changes go in Knex migrations under `src/db/migrations/`.
