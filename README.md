# INTEX-fall2026

Web app for Solomon Rise & Care Association (SR&C). One Express app serves three things:

- the **public site** for donors and partners (`/`)
- the **admin site** for SR&C staff (`/admin`)
- the **field app**, an offline-first installable web app for field staff (`/app/`)

BYU INTEX, Fall 2026. This is version 0.3, the third draft. See [docs/BUILD-REPORT-v0.3.md](docs/BUILD-REPORT-v0.3.md) for what changed, what is finished and what the team still needs to decide; [docs/BUILD-REPORT-v0.2.md](docs/BUILD-REPORT-v0.2.md) and [docs/BUILD-REPORT.md](docs/BUILD-REPORT.md) cover the earlier drafts.

## Stack

Node.js 24, Express 5, server-rendered EJS, plain CSS, vanilla browser JavaScript, Knex with the `pg` driver, PostgreSQL (Supabase for development, Amazon RDS for production). No front-end framework and no build step.

## Getting started

From nothing to a running app. You need [Node.js 24](https://nodejs.org) and Git.

1. **Get the code**, then switch to the branch the team is using (ask if unsure):
   ```
   git clone https://github.com/elisa-hermosilla/INTEX-fall2026.git
   cd INTEX-fall2026
   git checkout v0.3
   ```
2. **Install packages:**
   ```
   npm install
   ```
3. **Settings:** copy `.env.example` to a new file named `.env`, then get the real values from Jared (the database connection string above all). Never commit `.env`.
4. **Database:** nothing to do. The team shares one development database that is already set up. Run `npm run migrate` only if someone tells you a new migration was added.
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

The baseline SQL script also creates `admin@example.org` with the temporary password `ChangeMe-SRandC-2026`. Change or deactivate it before any real use.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the app and restarts it when a server file changes |
| `npm start` | Starts the app (used in production) |
| `npm run db:check` | Read-only: lists tables and views per schema and a few row counts |
| `npm run migrate` | Applies Knex migrations in `src/db/migrations/` |
| `npm run migrate:make -- name` | Creates a new migration file |
| `npm run db:seed` | **Clears demo data and rebuilds it** (projects, entries, photos, contacts, inquiries, stories, university board). Keeps staff accounts, lookups, the audit log |
| `npm run photos:import` | Copies the photos SR&C gave the team from `project-instructions/` into file storage (three sizes each, HEIC converted to JPEG). Run it once per computer; photos are never committed to Git. It needs the `Usable SR&C Resources` folder in `project-instructions/`. With `STORAGE_MODE=s3` it uploads them to the bucket |
| `npm run db:setup` | **Wipes and rebuilds the whole database** from `db/srandc_database.sql`. Run `npm run migrate` and `npm run db:seed` afterwards |
| `npm run test:field-sync` | Acceptance test: 10 entries with photos recorded offline, then synced (needs Chrome) |
| `node tests/edit-conflict.test.js` | Acceptance test: a change request that conflicts with a reviewer's edit |
| `node tests/handoff.test.js` | Acceptance test: publish a page update, approve a field entry and export the CRM, each within three clicks of the dashboard |
| `npm run test:reset` | Acceptance test: Forgot your password, from the request to signing in with the new password (uses its own account, `reset.test@example.org`) |
| `npm run test:roles` | Check: where each role lands after sign-in, and that only Field staff can use the field app |
| `node tests/page-weight.js` | Measures first-load size of the field app and public pages against the 1 MB budget |
| `npm run ai:accuracy` | Runs AI triage on the seeded inquiries and writes `docs/ai-accuracy-results.md` |
| `npm run check:clone` | Clones the current branch into a temporary folder, runs `npm ci` and loads the app, to prove a fresh clone works |
| `npm run brand:build` | Rebuilds the logo, favicon and app icons in `public/brand/` from the artwork in `project-instructions/Logos/` (only needed when the artwork changes) |

`db:seed` and `db:setup` change data everyone on the shared development database sees. Tell the team before running them. Both refuse to run when `NODE_ENV=production`.

## Settings

Every setting is an environment variable, documented in [.env.example](.env.example) and read only in `src/config.js`. The three switches that matter most:

| Variable | Development | Production |
| --- | --- | --- |
| `EMAIL_MODE` | `dev`: save to the database, print the text to the terminal and write the HTML to `storage/dev-emails/` | `ses`: send through Amazon SES |
| `STORAGE_MODE` | `disk`: files in `./storage` | `s3`: files in the `S3_BUCKET` bucket |
| `AI_MODE` | `mock`: built-in fake answers, no key needed | `claude`: the Claude API (`ANTHROPIC_API_KEY`) |

Switching any of them is a configuration change only; no code changes.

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
scripts/                 One-off scripts: photo import, logo and icon build, fresh clone check, AI accuracy test
tests/                   Playwright acceptance tests and measuring scripts
docs/                    Handoff documents (drafts) and the build report
```

## Database

`db/srandc_database.sql` creates six schemas (`core`, `field`, `crm`, `cms`, `uni`, `report`). Table names are unique across schemas and the Knex `searchPath` lists every schema, so queries use bare table names such as `knex('contact')`.

The SQL script is the baseline. Every later change is a Knex migration in `src/db/migrations/`. The changes made after the ERD was drawn are described in [docs/technical-guide.md](docs/technical-guide.md) so the ERD can be updated.

Public numbers are never typed in. They come from the read-only views in the `report` schema, which only count field entries a reviewer approved.

## Logo and brand

The logo and icon files in `public/brand/` are made from SR&C's artwork by `npm run brand:build` and are committed, so nobody needs to run it unless the artwork changes. `views/partials/logo.ejs` is the one place a page asks for the logo. Colors live in `public/css/tokens.css`.

## Documents

Drafts for the client handoff are in [docs/](docs/): admin guide, field app guide, technical guide, runbook, threat model, AI services, running costs, build vs buy, privacy policy and AI disclosure. Each is marked as a draft and lists what the team still needs to fill in. The build reports are `docs/BUILD-REPORT.md` (first draft) and `docs/BUILD-REPORT-v0.2.md`.
