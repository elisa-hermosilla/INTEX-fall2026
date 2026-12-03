# INTEX-fall2026

Web app for Solomon Rise & Care Association (SR&C). One Express app serves three things:

- the **public site** for donors and partners (`/`)
- the **admin site** for SR&C staff (`/admin`)
- the **field app**, an offline-first installable web app for field staff (`/app/`)

BYU INTEX, Fall 2026. This is version 0.5, the fifth draft. See [docs/BUILD-REPORT-v0.5.md](docs/BUILD-REPORT-v0.5.md) for what changed, what is finished and what the team still needs to decide; [docs/BUILD-REPORT-v0.3.md](docs/BUILD-REPORT-v0.3.md), [docs/BUILD-REPORT-v0.2.md](docs/BUILD-REPORT-v0.2.md) and [docs/BUILD-REPORT.md](docs/BUILD-REPORT.md) cover the earlier drafts.

## Stack

Node.js 24, Express 5, server-rendered EJS, plain CSS, vanilla browser JavaScript, Knex with the `pg` driver, PostgreSQL (Supabase for development, Amazon RDS for production). No front-end framework and no build step.

## Getting started

From nothing to a running app. You need [Node.js 24](https://nodejs.org) and Git.

1. **Get the code**, then switch to the branch the team is using (ask if unsure):
   ```
   git clone https://github.com/elisa-hermosilla/INTEX-fall2026.git
   cd INTEX-fall2026
   git checkout v0.5
   ```
2. **Install packages:**
   ```
   npm install
   ```
3. **Settings:** copy `.env.example` to a new file named `.env`, then get the real values from Jared (the database connection string above all). Never commit `.env`.
4. **Database:** nothing to do. The team shares one development database that is already set up. Run `npm run migrate` only if someone tells you a new migration was added (version 0.4 added nine; see [docs/technical-guide.md](docs/technical-guide.md)). Never run `npm run db:setup` on a database that holds data you want to keep.
5. **Photos (optional):**
   ```
   npm run photos:import
   ```
   The photos SR&C gave the team are not in Git. This command copies them into a local `storage/` folder. It needs the `Usable SR&C Resources` folder (ask Jared for it) placed at `project-instructions/Usable SR&C Resources/`. Without it the command says so and stops, and the app still runs: photos show as gray placeholders.
6. **Start the app:**
   ```
   npm run dev
   ```
   Open http://localhost:3000. Sign in at http://localhost:3000/sign-in with one of the [test accounts](#test-accounts). The 6-digit sign-in code is not emailed in development: it is printed in the terminal where `npm run dev` is running.

### If it doesn't start

| What you see | What to do |
| --- | --- |
| `Missing environment variable DATABASE_URL` (or another name) | `.env` is missing or that line is empty. Copy `.env.example` to `.env` and fill it in. |
| `ECONNREFUSED`, `ENOTFOUND`, a timeout, or "password authentication failed" | The database cannot be reached. Check `DATABASE_URL` in `.env` (special characters in the password must be URL-encoded) and your internet connection. `npm run db:check` tests just the database. |
| `Cannot find module ...` | Run `npm install` again. Do this after every `git pull`, because packages may have been added. |
| Syntax errors, or a warning about the Node version | The app needs Node.js 24. Check with `node --version`. |
| `EADDRINUSE` | Another copy of the app is already running on port 3000. Close it, or set `PORT=3001` in `.env`. |
| `NODE_ENV must be one of ...`, `TRUST_PROXY must be a whole number ...` or a similar message | A setting in `.env` has a value the app does not accept. Since version 0.4 the app checks every setting at start and refuses to run on a bad one. See [Settings](#settings). |
| Photos are gray boxes | Run step 5. |

To prove the committed code runs on a clean computer, run `npm run check:clone`. It clones the current branch into a temporary folder, installs packages and loads the app.

### Opening the app from a phone

When the app starts it prints two addresses: `http://localhost:3000` and the computer's address on the local network (for example `http://192.168.1.20:3000`). A phone on the **same Wi-Fi** can open the second one.

Pages load over that address, but phones only allow offline mode, installing the app, the camera and GPS on HTTPS sites. Test those parts of the field app on the deployed site, not over the network address. If the phone cannot connect, allow Node.js through the computer's firewall for private networks.

## Test accounts

`npm run db:seed` creates one account per role. The password for all of them is `SrcaDemo-2026`.

| Role | Email | Signs in to |
| --- | --- | --- |
| Admin and Field staff | admin.demo@example.org | Admin site (`/admin`), and the field app through its own sign-in link or the Field app item in the sidebar |
| Editor | editor.demo@example.org | Admin site |
| Viewer | viewer.demo@example.org | Admin site (read only) |
| Field staff | field.demo@example.org | Field app (`/app/`), English |
| Field staff | field2.demo@example.org | Field app, Pijin |

Sign-in asks for a 6-digit code sent by email. With `EMAIL_MODE=dev` nothing is really sent: the code is printed in the terminal running the app (and saved in the `crm.email_message` table). Every email is also written as an HTML file in `storage/dev-emails/`, so you can open it in a browser to see what the person would receive.

Anyone with an Admin, Editor or Viewer role lands on the admin site after signing in. Only people who hold the Field staff role can open the field app. "Forgot your password?" on the sign-in page emails a reset link (in development, look for it in the terminal). Tick "Trust this device for 30 days" to skip the code next time.

The baseline SQL script creates no account (since version 0.7; it used to create a starter admin with a published temporary password). On a database without the test accounts, create the first admin with `npm run create-admin`, which asks for the name, email and password.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the app and restarts it when a server file changes |
| `npm start` | Starts the app (used in production) |
| `npm run db:check` | Read-only: lists tables and views per schema and a few row counts |
| `npm run migrate` | Applies Knex migrations in `src/db/migrations/`. Keeps all data. This is how a database that already has data is brought up to date |
| `npm run migrate:make -- name` | Creates a new migration file |
| `npm run db:seed` | **Clears demo data and rebuilds it** (projects, entries, photos, contacts, inquiries, stories, university board). Keeps staff accounts, lookups, the audit log |
| `npm run photos:import` | Copies the photos SR&C gave the team from `project-instructions/` into file storage (three sizes each, HEIC converted to JPEG). Run it once per computer; photos are never committed to Git. It needs the `Usable SR&C Resources` folder in `project-instructions/`. With `STORAGE_MODE=s3` it uploads them to the bucket |
| `npm run db:setup` | **Wipes and rebuilds the whole database** from `db/srandc_database.sql`. Run `npm run migrate` and `npm run db:seed` afterwards |
| `npm run cleanup` | Removes expired sign-in codes, used or expired set-password and reset links, revoked or expired trusted devices, old one-time form tokens, expired sessions, failed sign-in rows older than 90 days, finished sign-in rows older than 2 years, and (in development) saved email files older than 7 days. Never touches the audit log, contacts, entries, photos or sent emails. Add `-- --dry-run` to only count. Schedule it weekly in production (see the runbook) |
| `npm run test:regressions` | Runs every regression test in `tests/regressions/` (57 files at the time of writing), each in its own fresh copy of a private local database. Never touches the shared database. Needs PostgreSQL installed on this computer (see below). Add words after `--` to run only files whose name contains one of them, for example `-- sec-01 csrf` |
| `npm run testdb -- <command>` | Manages the private local test database: `start`, `build`, `clone <name>`, `migrate <name>`, `url <name>`, `stop`, `destroy` (see below) |
| `npm run test:field-sync` | Acceptance test: 10 entries with photos recorded offline, then synced (needs Chrome) |
| `npm run test:conflict` | Acceptance test: a change request that conflicts with a reviewer's edit |
| `npm run test:handoff` | Acceptance test: publish a page update, approve a field entry and export the CRM, each within three clicks of the dashboard |
| `npm run test:reset` | Acceptance test: Forgot your password, from the request to signing in with the new password (uses its own account, `reset.test@example.org`) |
| `npm run test:roles` | Check: where each role lands after sign-in, and that only Field staff can use the field app |
| `npm run test:switch` | Acceptance test: a person with both an admin role and Field staff goes from the field app to the admin site and back with no redirect loop, and an entry waiting on the phone survives (needs Chrome) |
| `npm run test:weight` | Measures first-load size of the field app and public pages against the 1 MB budget |
| `npm run test:slow3g` | Loads the key pages on an emulated slow 3G connection (400 kbit/s, 400 ms delay) and checks the heading and first paragraph are readable within 5 seconds |
| `node tests/run-local.js <name> <script>` | Runs any test script against a fresh copy of the private local database instead of the shared one, for example `node tests/run-local.js acc tests/handoff.test.js` |
| `npm run ai:accuracy` | Runs AI triage on the seeded inquiries and writes `docs/ai-accuracy-results.md` |
| `npm run create-admin` | Creates an admin account from the command line: asks for the name, email and password. For the first admin of a new database |
| `npm run check:clone` | Clones the current branch into a temporary folder, runs `npm ci` and loads the app, to prove a fresh clone works |
| `npm run brand:build` | Rebuilds the logo, favicon and app icons in `public/brand/` from the artwork in `project-instructions/Logos/` (only needed when the artwork changes) |

`db:seed` and `db:setup` change data everyone on the shared development database sees. Tell the team before running them. Both refuse to run when `NODE_ENV=production`.

The acceptance tests `test:field-sync`, `test:conflict`, `test:handoff`, `test:reset`, `test:roles` and `test:switch` and the page-weight check read `DATABASE_URL` from `.env`, so they run against the shared database and add and remove test rows there. To keep them off it, run them through `node tests/run-local.js`.

### Testing without the shared database

`npm run test:regressions` and `npm run testdb` use a private PostgreSQL server that runs on this computer only, on port 54331 and address 127.0.0.1. They do not read `DATABASE_URL` and cannot reach the shared database. Its files are in the computer's temporary folder (`srandc-testdb`), outside the project and outside OneDrive.

- **You need PostgreSQL 15 or newer installed** on this computer. Only the programs are used (`initdb`, `pg_ctl`, `psql`); no service has to be running. The script looks for them in the folder named by `PG_BIN`, then on your `PATH`, then in `C:\Program Files\PostgreSQL\<version>\bin` on Windows, or the usual Homebrew and Linux folders. If it cannot find them it says so.
- The first run creates the server and builds a template database from `db/srandc_database.sql`, every migration and the demo seed. This takes a while. After that it rebuilds the template only when the baseline, a migration or the seed has changed, and each test gets a fresh copy of it in under a second.
- `npm run testdb -- start` starts the server. `build` rebuilds the template. `clone <name>` drops and re-creates database `<name>` from the template. `migrate <name>` applies new migration files to `<name>` and keeps its data. `url <name>` prints its connection string. `stop` stops the server. `destroy` stops it and deletes all its files.
- Each copy of the project (the main folder, a git worktree, a fresh clone) has its own set of databases on the one server, so copies with different migrations do not disturb each other.

## Settings

Every setting is an environment variable, documented in [.env.example](.env.example) and read only in `src/config.js`. The three switches that matter most:

| Variable | Development | Production |
| --- | --- | --- |
| `EMAIL_MODE` | `dev`: save to the database, print the text to the terminal and write the HTML to `storage/dev-emails/` | `ses`: send through Amazon SES |
| `STORAGE_MODE` | `disk`: files in `./storage` | `s3`: files in the `S3_BUCKET` bucket |
| `AI_MODE` | `mock`: built-in fake answers, no key needed | `claude`: the Claude API (`ANTHROPIC_API_KEY`, checked at start) |

Switching any of them is a configuration change only; no code changes.

Since version 0.4 the app checks every setting when it starts and refuses to run, with a message naming the setting, if a value is not allowed. Other settings:

| Variable | What it does | Default | Allowed values |
| --- | --- | --- | --- |
| `NODE_ENV` | Production turns on secure cookies, the HTTPS redirect and HSTS | `development` | exactly `development`, `test` or `production` |
| `PORT` | Port the app listens on | 3000 | a whole number from 1 to 65535 |
| `SESSION_SECRET` | Signs session cookies, form tokens and unsubscribe links | a fixed development value | In production it is required and must be at least 32 characters, and not the development value |
| `TRUST_PROXY` | How many proxies sit in front of the app. The app believes the `X-Forwarded-For` and `X-Forwarded-Proto` headers of exactly that many hops. With 0 the headers are ignored, so nobody can fake an address to get around the rate limits | 0 in development, 1 in production (one load balancer) | a whole number from 0 to 10. Raise it only if another proxy or CDN is added |
| `DISPLAY_TIMEZONE` | The time zone for dates and times in the admin site, emails and the CSV | `America/Denver` | any time zone name, for example `Pacific/Guadalcanal` |
| `DATABASE_SSL` | Use TLS for the database connection | `true` | `true` or `false` in any letter case. `false` only for a local PostgreSQL |
| `DATABASE_CA_PATH` | CA bundle used to verify the database server's certificate | none | a file path |
| `DB_POOL_MAX` | Most database connections one app process may open. Keep it small on the Supabase session pooler | 10 | a whole number from 1 to 100 |
| `STORAGE_MODE` | Where photos and documents live | `disk` | `disk` or `s3`. `s3` also needs `S3_BUCKET` |
| `EMAIL_MODE` / `AI_MODE` | See the table above | `dev` / `mock` | `dev` or `ses` / `mock` or `claude` |
| `ANTHROPIC_API_KEY` | The Claude API key. Checked at start since version 0.6 when `AI_MODE=claude` | none | Only the key itself: it starts with `sk-ant-` and has no spaces, line breaks or quote marks. If it comes from a secrets store, the secret must hold the key as plain text, not JSON |
| `AI_MODEL` | The Claude model | `claude-haiku-5-5` | a model name. Leave it unset to use the default |

A setting left empty uses its default.

### What the running app does on its own

- **Inquiry follow-ups.** When an inquiry arrives, the app triages it and sends the auto-reply in the background. It assigns no owner (since version 0.6); a returning contact's owner is emailed. On shutdown it waits up to 20 seconds for follow-ups that are still running. About 15 seconds after start, and then every 10 minutes, it looks at inquiries from the last 24 hours and does two separate things: it asks the AI again for an inquiry with no triage (at most 3 failed tries per inquiry, at least 10 minutes apart), and it sends the auto-reply to an inquiry that never got one. Asking the AI never sends an email, and each email is sent once per inquiry however often the follow-up runs. An auto-reply that was tried and failed is not retried. With several copies of the app running, each step is claimed in the database, so only one copy does it.
- **Sidebar counts.** The two badges in the admin sidebar are remembered for 30 seconds in each app process, and forgotten at once after any change made through that process. With several copies of the app running, one copy can show a number up to 30 seconds old.
- **Cleanup.** Nothing removes old sign-in codes, links and sessions by itself. Schedule `npm run cleanup`.

## Folder layout

```
db/srandc_database.sql   Baseline SQL script that creates the database
src/server.js            Starts the HTTP server
src/app.js               Express configuration and route mounting
src/config.js            Reads environment variables (the only file that does)
src/routes/public/       Public site pages and forms
src/routes/admin/        Admin site (dashboard, inquiries, field entries, stories, projects, site management, ...)
src/routes/app/          Field app shell, service worker and sync API
src/routes/auth.js       Sign-in, emailed codes, invites, forgot password
src/routes/media.js      Serves every photo and document, checking consent each time
src/middleware/          Sessions, sign-in and role checks, CSRF, rate limits, security headers
src/services/            Shared logic (entries, inquiries, consent, audit log, charts, Markdown, images)
src/storage/ src/email/ src/ai/   The three swappable modules (disk or S3, dev or SES, mock or Claude)
src/db/                  Knex config, migrations, seed, setup and check scripts
src/admin/data-tables.js Config that generates the Manage Data screens
views/                   EJS templates (public/, admin/, app/, auth/, emails/, partials/)
public/                  Static files: css/, js/, brand/ (logo and icons), app/ (field app), vendor/ (Leaflet, Toast UI Editor)
scripts/                 Scripts: photo import, logo and icon build, fresh clone check, AI accuracy test, cleanup, local test database (testdb.js)
tests/                   Playwright acceptance tests, measuring scripts, and regressions/ (the regression tests)
docs/                    Handoff documents (drafts) and the build report
```

## Database

`db/srandc_database.sql` creates six schemas (`core`, `field`, `crm`, `cms`, `uni`, `report`). Table names are unique across schemas and the Knex `searchPath` lists every schema, so queries use bare table names such as `knex('contact')`.

The SQL script is the baseline. Every later change is a Knex migration in `src/db/migrations/`. The changes made after the ERD was drawn are described in [docs/technical-guide.md](docs/technical-guide.md) so the ERD can be updated.

Public numbers are never typed in. They come from the read-only views in the `report` schema, which only count field entries a reviewer approved.

## Logo and brand

The logo and icon files in `public/brand/` are made from SR&C's artwork by `npm run brand:build` and are committed, so nobody needs to run it unless the artwork changes. `views/partials/logo.ejs` is the one place a page asks for the logo. Colors live in `public/css/tokens.css`.

## Documents

Drafts for the client handoff are in [docs/](docs/): admin guide, field app guide, technical guide, runbook, threat model, AI services, running costs, build vs buy, privacy policy and AI disclosure. Each is marked as a draft and lists what the team still needs to fill in. The build reports are `docs/BUILD-REPORT.md` (first draft), `docs/BUILD-REPORT-v0.2.md`, `docs/BUILD-REPORT-v0.3.md` and `docs/BUILD-REPORT-v0.4.md`.
