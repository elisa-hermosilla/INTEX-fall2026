# Technical guide

**DRAFT – team to review**

December 1, 2026. Updated for version 0.2.

Check against the finished build before publishing.

This guide is for a developer taking over the SR&C system. For day-to-day tasks see `docs/runbook.md`.

## Architecture

One Node.js application serves three things:

| Part | Address | Who uses it |
| --- | --- | --- |
| Public site | `/` | Donors, funders, partners |
| Admin site | `/admin` | SR&C staff (admin, editor, viewer) |
| Field app | `/app/` | Field staff, on phones, offline-first |

- **Server:** Node.js 24, Express 5, server-rendered EJS templates, plain CSS, vanilla browser JavaScript. No front-end framework and no build step.
- **Database:** PostgreSQL through Knex with the `pg` driver. Supabase in development, Amazon RDS in production.
- **Field app:** a Progressive Web App (PWA). A PWA is a website the phone can install and open without signal. It has its own service worker and stores data in the browser's IndexedDB database.
- **State:** the server keeps nothing in memory or on its own disk between requests. Sessions are in PostgreSQL. Files go through the storage module. This lets several instances run behind a load balancer.

### Database schemas

| Schema | Holds |
| --- | --- |
| `core` | Staff accounts, roles, sign-ins, MFA codes, pillars, projects and businesses, photos, audit log, AI call log |
| `field` | Field entries, people and consent, photo-person links, change requests |
| `crm` | Contacts, organizations, inquiries, notes, status history, emails, AI triage and reply drafts |
| `cms` | Pages and blocks, content versions, stories, board members, documents, donor newsletters (table `cms.donor_update`) |
| `uni` | University open problems, applications, rubric scores, milestones, progress reports |
| `report` | Read-only views that calculate every public number |

Table names are unique across schemas. The Knex `searchPath` lists every schema, so code uses bare names such as `knex('contact')`. Lookup tables have a stable `code` column. Code refers to codes, never numeric ids.

## Folder map

```
db/srandc_database.sql     Baseline schema and starter data
src/server.js              Starts the HTTP server
src/app.js                 Express setup and middleware order
src/config.js              The only file that reads environment variables
src/view-helpers.js        icon(), date and number formatters for templates
src/middleware/            session.js, security.js (headers, CSRF, rate limits), auth.js
src/routes/auth.js         Sign-in, MFA, invites, sign-out
src/routes/media.js        Serves photos and documents with consent checks
src/routes/public/         Public pages and forms
src/routes/admin/          Admin site, one file per area (crm, entries, stories, updates, projects,
                           university, site, users, data, audit)
src/routes/app/            Field app shell, service worker template, sync API
src/services/              accounts, audit, entries, consent, images, inquiries, markdown, charts,
                           content (versions), donor-updates, university, site-contact
src/storage/               File storage (disk or S3)
src/email/                 Email (dev or SES)
src/ai/                    AI features (mock or Claude)
src/db/                    Knex config, migrations/, seed.js, seed-data/
views/                     EJS templates; shared pieces in views/partials/ and views/admin/partials/
public/                    Static files: css/, js/, brand/, app/ (field app),
                           vendor/ (Leaflet map, Toast UI Editor)
scripts/                   One-off scripts (placeholder brand files, photo import, AI accuracy test)
tests/                     Playwright acceptance scripts
docs/                      These documents
```

## How data moves from the phone to the public site

1. **Phone.** The worker saves an entry. `public/app/js/app.js` writes it to IndexedDB and adds items to the `outbox` store: one for the entry, one for each photo. The phone creates every id (a UUID).
2. **Sync.** `public/app/js/sync.js` sends outbox items when there is signal: entry text first, then photos one at a time. It runs when the app opens, on the browser's `online` event, and through Background Sync where supported.
3. **Sync API.** `src/routes/app/index.js` receives `PUT /app/api/entries/:uuid` and `PUT /app/api/photos/:uuid`. Each is idempotent: a repeat of the same id returns success and creates nothing. The server sets `recorded_by` from the session.
4. **Pending.** The entry is stored in `field.field_entry` with review status Pending. Photos are resized by `src/services/images.js` and saved through the storage module.
5. **Review.** A reviewer approves, edits or rejects it in the admin site.
6. **Report views.** `report.v_approved_entry` and the views built on it include approved entries only. `report.v_publishable_photo` and `report.v_public_story` also apply the consent rules.
7. **Public pages.** Public routes read the report views directly, with no caching.

An item leaves the phone's outbox only after the server confirms it. If the session has expired, the API answers 401, the phone keeps everything, and the app asks the worker to sign in.

## Configuration

All settings are environment variables read in `src/config.js`. `.env.example` lists them.

| Variable | Purpose |
| --- | --- |
| `PORT` | Port the app listens on. Default 3000. The app listens on every network interface (`0.0.0.0`) and prints its local network address at start, so a phone on the same Wi-Fi can open it. Offline mode, install, camera and GPS need HTTPS, so test those on the deployed site. |
| `NODE_ENV` | `development` or `production`. Production turns on secure cookies, the HTTPS redirect and HSTS. |
| `APP_BASE_URL` | Public address of the site, used in emailed links. |
| `SESSION_SECRET` | Signs session cookies and hashes codes and tokens. Required in production. |
| `DATABASE_URL` | PostgreSQL connection string. |
| `DATABASE_SSL` | `true` for Supabase and RDS. `false` only for a local database. |
| `DATABASE_CA_PATH` | Path to a CA bundle. When set, the server certificate is verified. Use the AWS RDS bundle in production. |
| `DB_POOL_MAX` | Most database connections per app process. Default 10. |
| `STORAGE_MODE` | `disk` (development) or `s3` (production). |
| `STORAGE_DIR` | Folder used in disk mode. |
| `S3_BUCKET` | Bucket used in s3 mode. |
| `EMAIL_MODE` | `dev` (save and print, do not send) or `ses` (Amazon SES). |
| `EMAIL_FROM` | From address. In ses mode it must be on the verified domain. |
| `AI_MODE` | `mock` (built-in fake answers) or `claude` (the Claude API). |
| `ANTHROPIC_API_KEY` | Key for the Claude API. |
| `AI_MODEL` | Model name. Default `claude-haiku-5-5`. |
| `AWS_REGION` | Region for S3 and SES. Credentials come from the instance role. |
| `EXCHANGE_RATE_URL` | Exchange-rate API used to show SBD revenue in USD. |
| `SUPABASE_*` | Not used by the app. Kept for the team's reference. |

## The three switchable modules

Each has one entry file. No other code touches the service behind it. Changing mode is a configuration change only.

| Module | File | Modes | Notes |
| --- | --- | --- | --- |
| Storage | `src/storage/index.js` | `disk`, `s3` | `save()`, `get()`, `delete()` by storage key, for example `photos/2026/12/<uuid>.jpg`. |
| Email | `src/email/index.js` | `dev`, `ses` | Every message is saved to `crm.email_message` first. A failed send is recorded as failed and never throws. |
| AI | `src/ai/index.js` | `mock`, `claude` | Every call is logged to `core.ai_call_log`. A failed call returns `{ ok: false }` and never throws. |

All images and documents are served through `src/routes/media.js`, never straight from storage. Each request re-checks consent, hidden status and publication.

## Sessions and security

Middleware order is set in `src/app.js`.

- **HTTPS redirect and headers** (`src/middleware/security.js`): redirect to HTTPS in production, a content security policy that allows only our own scripts, and HSTS in production.
- **Sessions** (`src/middleware/session.js`): stored in `public.session` through the Knex pool. The cookie `srca.sid` is httpOnly, secure in production, and SameSite=Lax. Admin sessions end after 8 hours of inactivity. Field app sessions last 30 days and renew on each request.
- **Sign-in** (`src/routes/auth.js`, `src/services/accounts.js`): bcrypt passwords, a 6-digit emailed code valid for 10 minutes, a 30-day trusted-device cookie `srca.td`, lockout for 15 minutes after 5 failed passwords. Codes and tokens are stored as keyed hashes.
- **Roles** (`src/middleware/auth.js`): `requireAdminSite`, `requirePermission('can_publish')` and `requireAdmin` check the yes/no columns on `core.role` on the server for every route.
- **CSRF:** one token per signed-in session, sent as the hidden field `_csrf`. Multipart forms send it in the URL (`?_csrf=`). The field app API instead requires the header `X-Requested-With: srca-app`.
- **Rate limits:** 5 public form submissions per IP per hour, and 30 sign-in attempts per IP per 15 minutes. Counters are in memory per instance.
- **Audit log:** `src/services/audit.js`. Call `audit.log()` from every route that writes.

## The service worker and versions

- Source: `src/routes/app/sw-template.js`, served at `/app/sw.js` with scope `/app/`.
- The server builds a version from a hash of the app's files. When any file changes, the service worker changes.
- The browser installs the new worker in the background. It takes over the next time the app is opened. There are no update banners.
- The worker caches the shell and its files, serves them when offline, and never touches `/app/api/` requests.

## Migrations and seed

- `db/srandc_database.sql` is the baseline. `npm run db:setup` rebuilds from it and **wipes all data**. Development only.
- Later schema changes are Knex migrations in `src/db/migrations/`. Run them with `npm run migrate`.
- `npm run db:seed` rebuilds the demo data. It clears projects, entries, contacts, inquiries, stories and university data first. It keeps staff accounts, lookups and the audit log.
- `npm run photos:import` copies the photos SR&C gave the team into file storage through the storage module, at three sizes each. iPhone HEIC files are converted to JPEG with the `heic-convert` package (a development dependency). Run it once per computer or bucket, before `db:seed`. The seed reads the manifest the import writes (`photos/srandc/manifest.json`) and creates the `core.photo` rows, alt text and consent records. Without the import, the seed uses placeholder pictures. Photos are never committed to Git.

### What is real in the seed

Mission, vision, core values, tagline, history, founder bios, legal status and contact details are SR&C's own, taken from its company profile and founders bio. Projects, businesses, field entries, numbers, stories and inquiries are invented. Board members and partners that are placeholders are marked `TODO(team)` in `src/db/seed.js`.

### Database changes since the ERD

Update the ERD and the database documentation with these.

**Migration `20261201000100_decisions_database_changes.js`** (the team's "Database changes" list)

- New table `field.photo_person` (`photo_id`, `person_id`). `core.photo.person_id` dropped.
- `core.photo.is_hidden boolean NOT NULL DEFAULT false`.
- `archived_at` and `archived_by` on `crm.contact`, `crm.organization`, `cms.story`, `cms.document`, `uni.open_problem`.
- `is_active boolean NOT NULL DEFAULT true` on every lookup table that lacked it, including `core.role`.
- `crm.inquiry_type.default_owner_user_id`.
- Views `report.v_publishable_photo` and `report.v_public_story` rebuilt for the new consent link, hidden photos and archived stories.

**Migration `20261201000200_build_support.js`** (additions the features needed)

| Change | Why |
| --- | --- |
| Table `public.session` | Sessions in PostgreSQL |
| `core.sign_in.outcome`; `session_sid` now nullable | Log failed attempts as well as sign-ins |
| `core.staff_user.must_change_password` | Temporary passwords must be changed |
| Table `core.user_invite` | 72-hour invite links |
| Table `core.exchange_rate` | Saved daily SBD to USD rate |
| `core.project.slug`, `core.project.photo_id` | Business profile addresses and a cover photo |
| `cms.board_member.bio` | Board bios |
| `crm.contact.erased_at` | Marks a privacy erase |
| `field.field_entry.expected_photos` | "2 of 3 photos received" |
| `uni.application.report_token_hash` | Private progress-report links |
| More values allowed in `crm.email_message.email_type` | `invite`, `account_ready`, `university` |

**Migration `20261202000100_v02_changes.js`** (version 0.2)

| Change | Why |
| --- | --- |
| New row `question` ("Ask a question") in `crm.inquiry_type` | The short message form on Contact and Get Involved |
| View `report.v_triage_accuracy` dropped | The AI Accuracy page was removed. `crm.ai_triage` and override logging remain |
| New `cms.page` rows `stories`, `documents`, `university-projects`, each with an `intro` block | Info was split into separate pages |
| Titles changed for pages `get-involved`, `info` (now "Impact & Results") and `business-profiles` (now "Projects & Businesses") | The slugs are kept as identifiers so text and version history stay |
| New blocks `tagline` (home) and `contact_phone_1`, `contact_phone_2`, `contact_address` (contact) | Real tagline and office contact details |

Check `src/db/migrations/` for the full list.

## How to extend

### Add a public page

1. Add a route in a file under `src/routes/public/` (`pages.js` for the main pages, `info.js` for the pages under Info).
2. Add a template in `views/public/` that includes `partials/head`, `partials/public-header` and `partials/public-footer`.
3. Use the tokens in `public/css/tokens.css`. Do not put hex colors in other stylesheets.
4. Keep the first load under 1 MB.

Shared public pieces:

- `.pill-link` is the small rounded chip for links to other pages. Links inside body paragraphs stay ordinary underlined links.
- `data-reveal` on an element fades it in when it scrolls into view. `data-reveal-group` on a container reveals its children one at a time (`public/js/reveal.js`). Content is visible without JavaScript and motion is off for people who ask for reduced motion.
- A link with `data-inquiry-open="<inquiry type code>"` opens the inquiry pop-up with that type chosen. Its `href` is the full-page form, `/get-involved/form?type=<code>`, which is what works without JavaScript.

### Add an admin list page

Include `views/admin/partials/list-head.ejs` for the tabs with counts, the search box, the Filters pop-up and Clear filters. Its header comment lists the values to pass. `public/js/admin-list.js` applies filters at once and loads more rows on scroll for a link marked `data-load-more`. Use `<a class="back-link">` instead of breadcrumbs.

### Add a long text field with the visual editor

Put `data-rich-editor` on the `<textarea>` and include `views/admin/partials/editor-assets.ejs` on the page. `public/js/admin-editor.js` turns it into a Word-style editor (Toast UI Editor, vendored in `public/vendor/toastui/`, loaded only on admin editing pages). The value still saves as Markdown, and the server renders Markdown with raw HTML off (`src/services/markdown.js`). Without JavaScript the plain textarea is used.

### Change what Site Management can edit

Each page's sections are listed in `PAGE_SECTIONS` in `src/routes/admin/site.js`, the fields are defined in `src/admin/content-form.js`, and content is saved through `src/services/content.js`, which keeps versions in `cms.content_version` per page. The full-screen preview renders `views/admin/site/_preview-section.ejs`, which mirrors the public markup: if a public layout changes, change its twin there too.

### Add a table to Manage Data

Add one entry to the config file `src/admin/data-tables.js` with its columns, labels, field types, required fields and dropdowns. No new screens are needed. Projects and businesses have their own page (`src/routes/admin/projects.js`) but reuse this config for their add and edit forms.

### Add a migration

1. Run `npm run migrate:make -- short_name`.
2. Write `up` and `down`. Use schema-qualified names in raw SQL.
3. Run `npm run migrate`. Tell anyone sharing the development database first.

### Add text to the field app

1. Add the key and English text to `public/app/strings/en.js`.
2. Add the Pijin text to `public/app/strings/pis.js`. A missing key falls back to English.
3. Use it with `data-t="key"` in `views/app/shell.ejs` or `t('key')` in `app.js`. Never type visible text into a screen.

## Tests

| Command | What it does |
| --- | --- |
| `npm run test:field-sync` | Records 10 entries with photos offline in Chrome, reconnects, and checks nothing is lost or duplicated. |
| `node tests/edit-conflict.test.js` | A change request made offline that conflicts with a reviewer's edit. |
| `node tests/handoff.test.js` | Publish a page update, approve a field entry and export the CRM, each within three clicks of the dashboard. |
| `node tests/page-weight.js` | First-load size of the field app and every public page against the 1 MB budget. |
| `node tests/shots.js <dir> <email> <password> <paths>` | Screenshots pages at phone and desktop widths. |
| `npm run ai:accuracy` | Runs AI triage on the sample inquiries and reports accuracy. |

In `EMAIL_MODE=dev` the sign-in code is printed to the server console and saved in `crm.email_message`.

## Known limits

See `docs/BUILD-REPORT.md` (first draft) and `docs/BUILD-REPORT-v0.2.md` (version 0.2) for what is finished, what is not, and every `TODO:` left in the code.
