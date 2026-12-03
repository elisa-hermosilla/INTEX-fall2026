# Technical guide

**DRAFT – team to review**

December 2, 2026. Updated for version 0.5.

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
src/routes/auth.js         Sign-in, MFA, invites, forgot password, sign-out
src/routes/media.js        Serves photos and documents with consent checks
src/routes/public/         Public pages and forms
src/routes/admin/          Admin site, one file per area (crm, entries, stories, updates, projects,
                           university, site, users, data, audit)
src/routes/app/            Field app shell, service worker template, sync API
src/services/              accounts, password-reset, audit, entries, consent, images, inquiries,
                           markdown, charts, content (versions), donor-updates, university, site-contact
src/storage/               File storage (disk or S3)
src/email/                 Email: index.js sends (dev or SES), render.js builds each message
src/ai/                    AI features (mock or Claude)
src/db/                    Knex config, migrations/, seed.js, seed-data/
views/                     EJS templates; shared pieces in views/partials/ and views/admin/partials/;
                           email templates in views/emails/
public/                    Static files: css/, js/, brand/, app/ (field app),
                           vendor/ (Leaflet map, Toast UI Editor)
brand-kit/                 The logo in every format (PNG, SVG, PDF, editable source) and the
                           brand guide; not served, read only by the logo build (version 0.8)
scripts/                   One-off scripts (logo and icon build, photo import, fresh clone check,
                           AI accuracy test)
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

An item leaves the phone's outbox only after the server confirms it. If the session has expired, the API answers 401, the phone keeps everything, and the app asks the worker to sign in. If the account does not hold the Field staff role, the API answers 403 `not_field`; the phone also keeps everything and tries again later, so nothing is lost if the role is given back.

## Configuration

All settings are environment variables read in `src/config.js`. `.env.example` lists them. Every value is checked at start, and the app refuses to run, naming the setting, when one is not allowed (version 0.4). An empty value uses the default.

| Variable | Purpose |
| --- | --- |
| `PORT` | Port the app listens on, a whole number from 1 to 65535. Default 3000. The app listens on every network interface (`0.0.0.0`) and prints its local network address at start, so a phone on the same Wi-Fi can open it. Offline mode, install, camera and GPS need HTTPS, so test those on the deployed site. |
| `NODE_ENV` | Exactly `development`, `test` or `production`; anything else stops the app. Default `development`. Production turns on secure cookies, the HTTPS redirect and HSTS. |
| `TRUST_PROXY` | How many proxies sit in front of the app, a whole number from 0 to 10. The app believes the `X-Forwarded-For` and `X-Forwarded-Proto` headers of exactly that many hops. Default 0 in development (the headers are ignored, so nobody can fake an address to get around the rate limits) and 1 in production (one load balancer). |
| `DISPLAY_TIMEZONE` | Time zone name for dates and times in the admin site, emails and the CSV. Default `America/Denver`. An unknown name stops the app. |
| `APP_BASE_URL` | Public address of the site, used for every link and for the logo image in emails. Default `http://localhost:3000`. |
| `SESSION_SECRET` | Signs session cookies and hashes codes and tokens. Required in production, where it must be at least 32 characters and not the development value. |
| `DATABASE_URL` | PostgreSQL connection string. |
| `DATABASE_SSL` | `true` or `false`, in any letter case. Default `true`. `true` for Supabase and RDS; `false` only for a local database. |
| `DATABASE_CA_PATH` | Path to a CA bundle. When set, the server certificate is verified. Use the AWS RDS bundle in production. |
| `DB_POOL_MAX` | Most database connections per app process, a whole number from 1 to 100. Default 10. Keep it small on the Supabase session pooler. |
| `STORAGE_MODE` | `disk` (development) or `s3` (production). `s3` needs `S3_BUCKET`. |
| `STORAGE_DIR` | Folder used in disk mode. |
| `S3_BUCKET` | Bucket used in s3 mode. |
| `EMAIL_MODE` | `dev` (save, print the text and write the HTML to `storage/dev-emails/`; do not send) or `ses` (Amazon SES). |
| `EMAIL_FROM` | From address, the address only. In ses mode it must be on the verified domain. The older form `Name <address>` is still understood. |
| `EMAIL_FROM_NAME` | The name shown beside the From address. Default "Solomon Rise & Care Association". |
| `EMAIL_REPLY_TO` | Optional address replies go to, when it is not `EMAIL_FROM`. |
| `AI_MODE` | `mock` (built-in fake answers) or `claude` (the Claude API). |
| `ANTHROPIC_API_KEY` | Key for the Claude API. With `AI_MODE=claude` the app refuses to start unless it starts with `sk-ant-` and has no spaces, line breaks or quote marks (v0.6). |
| `AI_MODEL` | Model name. Default `claude-haiku-5-5`. |
| `AWS_REGION` | Region for S3 and SES. Credentials come from the instance role. |
| `EXCHANGE_RATE_URL` | Exchange-rate API used to show SBD revenue in USD. |
| `SUPABASE_*` | Not used by the app. Kept for the team's reference. |

## The three switchable modules

Each has one entry file. No other code touches the service behind it. Changing mode is a configuration change only.

| Module | File | Modes | Notes |
| --- | --- | --- | --- |
| Storage | `src/storage/index.js` | `disk`, `s3` | `save()`, `get()`, `delete()` by storage key, for example `photos/2026/12/<uuid>.jpg`. |
| Email | `src/email/index.js` | `dev`, `ses` | Every message is saved to `crm.email_message` first. A failed send is recorded as failed and never throws. See "Email" below. |
| AI | `src/ai/index.js` | `mock`, `claude` | Every call is logged to `core.ai_call_log`. A failed call returns `{ ok: false }` and never throws. |

All images and documents are served through `src/routes/media.js`, never straight from storage. Each request re-checks consent, hidden status and publication.

## Email

Every email is a branded HTML message with a plain-text version (version 0.3).

- **Sending:** `send()` in `src/email/index.js` takes `to`, `subject`, `text`, `html`, `type`, and optionally `headers` (a list of `{ name, value }`), `replyTo`, `contactId`, `inquiryId`, `sentByUserId` and `storedBody`. It resolves to `{ ok: true, id, devFile }` or `{ ok: false, id, error }` and never throws. An email with an empty subject, text or HTML part is refused, saved as `failed` and logged (version 0.6). `existingId` completes a row that was written earlier (the newsletter's queued rows, and the follow-up emails an inquiry claims before sending).
- **What is saved:** the plain-text version goes in `crm.email_message.body`. For sign-in codes, invite links and reset links in ses mode, the short `storedBody` is saved instead, so a working code or link is never kept.
- **SES mode:** sends both parts (`Body: { Html, Text }`), From as `"Name" <address>`, the Reply-To address, and any extra headers. No credentials are passed: the AWS SDK's default chain finds them (access keys in `.env` on a laptop, the instance role on Elastic Beanstalk).
- **Dev mode:** prints the text version to the terminal and writes the HTML to `storage/dev-emails/<timestamp>-<type>.html`, printing that path, so the email can be opened in a browser.
- **Building a message:** `render(name, data)` in `src/email/render.js` is async and resolves to `{ subject, html, text, type }`. The usual call is `email.send({ to, ...(await render('invite', data)) })`.
- **Templates:** `views/emails/layout.ejs` is the shared HTML layout (600 px table, inline styles, the logo in its own white rounded box in the header, which stays white when a mail program switches to dark mode (version 0.6), footer with the office address and why the person got the email, a hidden preheader). Each email is `views/emails/<name>.ejs` plus `<name>.txt.ejs` for the text version; `layout.txt.ejs` wraps the text.
- **Colors:** email programs ignore CSS variables, so the brand colors are repeated once as constants in `render.js`, copied from `public/css/tokens.css`. Change both together.
- **Donor Newsletter:** carries the unsubscribe link in the footer and the `List-Unsubscribe` and `List-Unsubscribe-Post` headers. `POST /unsubscribe/:contactId/:token` in `src/routes/public/updates.js` answers the mail program's one-click request.
- **Preview:** `/admin/email-templates` (admins only, `src/routes/admin/emails.js`) shows every template with sample data, as HTML and as text, and has **Send test email to me**. Test sends are saved with type `other` and a `[TEST]` subject.

### Add an email

1. Add an entry to `TEMPLATES` in `src/email/render.js`: `type` (the value saved in `crm.email_message.email_type`), `label`, `subject`, `preheader`, `reason` and `sample` data.
2. Add `views/emails/<name>.ejs` and `views/emails/<name>.txt.ejs`. Print every value with `<%= %>`. Use the `button()` helper for a button; it also writes the link out as text under it.
3. If `type` is new, add it to the CHECK constraint on `crm.email_message.email_type` in a migration (see `20261203000100_v03_email_types.js`).
4. Open `/admin/email-templates` to check it.

## Sessions and security

Middleware order is set in `src/app.js`.

- **HTTPS redirect and headers** (`src/middleware/security.js`): redirect to HTTPS in production, a content security policy that allows only our own scripts, and HSTS in production.
- **Sessions** (`src/middleware/session.js`): stored in `public.session` through the Knex pool. The cookie `srca.sid` is httpOnly, secure in production, and SameSite=Lax. Admin sessions end after 8 hours of inactivity. Field app sessions last 30 days and renew on each request.
- **Sign-in** (`src/routes/auth.js`, `src/services/accounts.js`): bcrypt passwords, a 6-digit emailed code valid for 10 minutes, a 30-day trusted-device cookie `srca.td`, lockout for 15 minutes after 5 failed passwords or codes. The lockout lives on `core.staff_user` (`failed_sign_ins`, `failed_since`, `locked_until`), and one `UPDATE ... RETURNING` (`reserveAttempt`) checks and counts each try, so parallel guesses cannot beat the limit. An unknown email, a deactivated account, a wrong password and a locked account get the same message and status, and each runs one bcrypt comparison (a dummy hash when there is no account to check). Codes and tokens are stored as keyed hashes. Only the newest code works. The sign-in code email's subject has no code, and in `ses` mode the saved body is a short note.
- **Roles** (`src/middleware/auth.js`): `requireAdminSite`, `requirePermission('can_publish')` and `requireAdmin` check the yes/no columns on `core.role` on the server for every route. Each loaded user also has `hasAdminAccess` (holds Admin, Editor or Viewer) and `hasFieldAccess` (holds Field staff).
- **Where people land** (`destination()` in `src/routes/auth.js`): anyone with `hasAdminAccess` gets an admin session and lands on `/admin`. Someone with Field staff alone gets a field session and lands on `/app/`. A `next` address under `/app` is honored for an admin-site user only if they also hold Field staff; then they get a field session.
- **Field app access:** `GET /app/` redirects a signed-in admin-site user without Field staff to `/admin`. Every `/app/api` route answers 403 `not_field` to a user without `hasFieldAccess`. People with both kinds of role see **Field app** in the admin sidebar and **Admin site** on the app's home screen (the bootstrap response carries `user.adminSite`). A field session is still refused by the admin site, so that button leads to sign-in.
- **A sign-in that was ended on a phone** (an admin's Sign out under Users, a password reset, or a deactivated account): on its next contact with the server the field app learns the session has ended (`sessionEnded` in `public/app/js/sync.js`, answered by `endedReason` in `src/routes/app/index.js`). It then clears the worker's history, name and project list from the phone. Entries that had not uploaded are kept, because the server no longer accepts uploads from the ended session; they upload after the next sign-in. This is the agreed behavior (v0.5): no work is lost. A phone that never reaches the server is never cleared.
- **Forgot your password** (`src/services/password-reset.js`, routes in `src/routes/auth.js`): `/forgot-password` always shows the same message. An active user is emailed a link holding a random token; only its keyed hash is stored in `core.user_invite` with purpose `reset`, valid 60 minutes, single use. A new request cancels earlier unused links. `/reset-password/:token` applies the usual password rules. A finished reset ends all of that user's sessions, deletes their trusted devices, writes a `password_reset` marker row in `core.sign_in` (which lifts a lockout), clears `must_change_password`, and sends a "password changed" email. The email is sent without waiting, so known and unknown addresses answer in the same time.
- **CSRF:** one token per signed-in session, sent as the hidden field `_csrf`. Multipart forms send it in the URL (`?_csrf=`). The field app API instead requires the header `X-Requested-With: srca-app`. The forgot-password and reset forms are used signed out, so they carry a token that is also kept in a signed cookie, `srca.at` (`anonymousCsrfToken`, `anonymousCsrfValid`). No session row is stored for visitors who are not signed in.
- **Rate limits:** 10 accepted submissions per public form per IP per hour (a post the form refuses is not counted, and each form has its own counter), 30 sign-in attempts per IP per 15 minutes, 60 opens of the forgot-password page per IP per 15 minutes, and for reset requests 5 per IP per hour and 3 per typed email address per hour. The address used is the one `TRUST_PROXY` allows. When the per-address limit is reached the usual page is shown and no email is sent. Counters are in memory per instance.
- **Audit log:** `src/services/audit.js`. Call `audit.log()` from every route that writes. A trigger (`core.audit_log_protect`, migration `20261204000800`) refuses UPDATE, DELETE and TRUNCATE on `core.audit_log`. The one exception is the contact erase route in `src/routes/admin/crm.js`, which sets `srandc.audit_rewrite` to `erase` inside its own transaction and rewrites the erased person's name in earlier entries. The database owner can still disable the trigger.
- **Background work** (`src/server.js`): on shutdown the app waits up to 20 seconds for inquiry follow-ups (`settle` in `src/services/inquiries.js`). About 15 seconds after start and every 10 minutes, `recoverMissed` looks at inquiries from the last 24 hours (not younger than 2 minutes) and runs two separate jobs (v0.6): AI triage for an inquiry with no `crm.ai_triage` row (at most 3 failed tries, counted in `crm.inquiry.triage_attempts`, at least 10 minutes apart by `triage_last_attempt_at`; it sends nothing), and the email steps for an inquiry with no auto-reply row (it never asks the AI; an auto-reply that already failed is not retried). Every follow-up email is claimed first (`claimEmail`: a short advisory lock per inquiry, then a `queued` row in `crm.email_message`), so the auto-reply and the owner notice go out once per inquiry whoever runs the follow-up. `email.send()` refuses an email with an empty subject, text or HTML part.
- **Sidebar counts** (`src/services/nav-counts.js`): the two badge counts are cached for 30 seconds per process, and cleared after every request that changes data. With several copies of the app a badge can be up to 30 seconds old.
- **Cleanup:** `npm run cleanup` (`scripts/cleanup.js`) removes expired codes, links, devices, form tokens, sessions and old sign-in rows. It must be scheduled; see the runbook.

## The service worker and versions

- Source: `src/routes/app/sw-template.js`, served at `/app/sw.js` with scope `/app` (no trailing slash, allowed by the header `Service-Worker-Allowed`), so the address `/app` also opens offline. Phones set up before version 0.4 have a worker with the old scope `/app/`; the app removes it once the new one is working.
- The server builds a version from a hash of the app's files. When any file changes, the service worker changes.
- The browser installs the new worker in the background. It takes over the next time the app is opened. There are no update banners.
- The worker caches the shell and its files, serves them when offline, and never touches `/app/api/` requests.

## Migrations and seed

- `db/srandc_database.sql` is the baseline. `npm run db:setup` rebuilds from it and **wipes all data**. Development only.
- Later schema changes are Knex migrations in `src/db/migrations/`. Run them with `npm run migrate`.
- `npm run db:seed` rebuilds the demo data. It clears projects, entries, contacts, inquiries, stories and university data first. It keeps staff accounts, lookups and the audit log.
- `npm run photos:import` copies the photos SR&C gave the team into file storage through the storage module, at three sizes each. iPhone HEIC files are converted to JPEG with the `heic-convert` package (a development dependency). Run it once per computer or bucket. If the source folder (`project-instructions/Usable SR&C Resources/`) is missing it says so and stops without an error; the app still runs and photos show as placeholders. After a database rebuild, run it before `db:seed`. The seed reads the manifest the import writes (`photos/srandc/manifest.json`) and creates the `core.photo` rows, alt text and consent records. Without the import, the seed uses placeholder pictures. Photos are never committed to Git.

### Logo and icons

- The files in `public/brand/` are built from SR&C's artwork by `npm run brand:build` (`scripts/build-brand.js`) and are committed. The artwork lives in `brand-kit/` (in the repository since version 0.8; PNG, SVG, PDF and editable source) and is never read while the app runs. Run the script only when the artwork changes.
- It writes each logo at the size shown and at double size (`name.png`, `name@2x.png`), plus `favicon.ico` (16, 32, 48), `favicon-32.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` and `apple-touch-icon.png`.
- `views/partials/logo.ejs` is the only place a page asks for the logo. `variant` is `white` (white icon with the name as text, for teal backgrounds), `color` (color icon with the name as text), `icon` (the icon alone; add `tone: 'white'` on teal) or `stacked` (the full color logo, used on sign-in pages and in emails).
- **The horizontal `logo-full-*` artwork is deliberately not used.** In the files received in December 2026 its small print reads "Rise & Care Assocation". The site shows the icon with the name as real text instead. When corrected files arrive, see the note at the top of `scripts/build-brand.js`.

### Check that a fresh clone runs

`npm run check:clone` (`scripts/check-clone.js`) clones the current branch into a temporary folder outside the project, runs `npm ci`, loads the app with a dummy environment and resolves every `require()` in `src/` and `scripts/`. It only sees committed files. Run it before sharing a branch. It exists because a `.gitignore` rule once hid `src/storage/` from Git; top-level ignore rules now start with `/`.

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

**Migration `20261203000100_v03_email_types.js`** (version 0.3)

| Change | Why |
| --- | --- |
| `password_reset` and `password_changed` added to the values allowed in `crm.email_message.email_type` (CHECK constraint `email_message_ck2`); column comment updated | The two forgot-password emails |

**Migration `20261203000200_v03_password_reset_and_roles.js`** (version 0.3)

| Change | Why |
| --- | --- |
| `core.user_invite.purpose varchar(20) NOT NULL DEFAULT 'invite'`, with CHECK `user_invite_purpose_ck` (`invite` or `reset`); table and column comments updated | Reset links share the invite table: `invite` is an admin-sent set-password link (72 hours), `reset` is a link requested on the Forgot your password page (60 minutes) |
| `password_reset` added to the values allowed in `core.sign_in.end_reason` (CHECK `sign_in_ck2`) | Sessions ended by a password reset |
| `password_reset` added to the values allowed in `core.sign_in.outcome` (CHECK `sign_in_ck3`); column comment updated | A marker row written when a password is reset. It is not a sign-in; it is what lifts a lockout |
| Demo data only: a `core.user_role` row giving `admin.demo@example.org` the Field staff role, if that account exists | To show the switch between the admin site and the field app. Does nothing in production |

No tables were added in version 0.3.

**Migrations `20261204000100` to `20261204000800`** (version 0.4). Apply them with `npm run migrate`, never `npm run db:setup` on a database with data.

| Migration | Change |
| --- | --- |
| `20261204000100_v04_foundation` | New table `core.form_submission` (hash of a form's one-time token, `created_at`, `result`): a repeat of the same form is not acted on twice |
| `20261204000150_v04_photo_review` | `core.photo.needs_review`, `reviewed_at`, `reviewed_by`; `report.v_publishable_photo` leaves out photos still waiting for review |
| `20261204000200_v04_accounts` | `core.staff_user.failed_sign_ins`, `failed_since`, `locked_until` (CHECK `failed_sign_ins >= 0`); `core.trusted_device.last_used_at`; a lock in force at migration time is carried over |
| `20261204000300_v04_field_app` | Index `sign_in_session_sid_idx` on `core.sign_in (session_sid)` |
| `20261204000400_v04_entries_newsletter` | `core.photo.no_people`; new consent rule in `report.v_publishable_photo` and `report.v_public_story` (a consent time in the future does not count; a field photo with nobody linked and `no_people` not set counts as showing everyone on its entry); `field.field_entry.edited_after_approval_at` and `_by`; Donor Newsletter "sending" status, who sent it, a heartbeat, and `crm.email_message.donor_update_id`; `cms.donor_update.updated_at`; table `cms.story_slug_history` filled by a trigger |
| `20261204000500_v04_crm` | `crm.contact.last_name` is an empty string, not "-", for one-word names (existing rows repaired) |
| `20261204000600_v04_site` | `cms.content_version.base_data`, `field_log`, `edit_no`; `uni.application_score.max_points` (filled by a trigger when not given); `updated_at` and its trigger on the tables Manage Data edits that lacked one |
| `20261204000700_v04_public` | Rebuilt views `v_business_latest_metrics`, `v_business_monthly_revenue`, `v_headline_results`, `v_pillar_results` (new last column `active_businesses`), `v_public_story` (a story dated in the future is not public yet); new view `report.v_people_employed_by_month`; indexes for the public photo lookup and story paging; `crm.organization` unique on lower-case name (duplicates merged); `uni.application` one per team per problem; `crm.inquiry.submitted_name`; Home mission text |
| `20261204000800_v04_overdue_and_audit_protection` | Function `core.business_days_after(date, date)` and a faster `report.v_overdue_inquiry` (same columns and meaning); index `inquiry_unanswered_idx`; audit log triggers `audit_log_append_only` and `audit_log_no_truncate` |
| `20261205000100_v05_text` (version 0.5) | Stored text only: `cms.document_type` label "Use of Funds" (code `where_money_goes` unchanged), document title, Documents intro, privacy retention sentence, placeholder board members and partners. No tables or columns. |
| `20261206000100_v06_triage_attempts` (version 0.6) | `crm.inquiry.triage_attempts smallint NOT NULL DEFAULT 0` (CHECK `>= 0`) and `crm.inquiry.triage_last_attempt_at timestamptz`: failed AI triage calls are counted so the recovery job waits between tries and stops after three. |
| `20261207000100_v07_contact_person` (version 0.7) | Rows only: four `cms.page_block` rows on the Contact page (`person_name`, `person_role`, `person_email`, `person_phone`) holding a placeholder contact person. No tables or columns. |
| `20261207000200_v07_view_grant` (version 0.7) | Grants only: `srandc_app` and `srandc_readonly` get `SELECT` on every view in `report` again. The v0.4 migration re-created `report.v_business_monthly_revenue` and so dropped its grants. Skipped for a role that does not exist. |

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

### Show a form's problems (version 0.6)

One pattern for every form on the public site, the admin site and the sign-in pages:

- The route builds `errors`, an object of `{ fieldName: 'One full sentence.' }`, and renders the form again (status 400 or 422).
- The view includes `views/partials/form-errors.ejs` above the form. It prints one short red line with an icon (`role="alert"`): "Please fill out all required fields." when every problem is an empty required field, the problem itself when there is exactly one, otherwise "Please fix the fields marked in red." There is no box and no list.
- Each field is wrapped in `<div class="field has-error">` when it has a problem, gets `fieldAria(errors, name)` on its input (`aria-invalid`, `aria-describedby`) and `fieldError(errors, name)` under it. `fieldError` prints a few words ("Required", or the first clause of the sentence) and keeps the full sentence as a tooltip. The helpers `errorLine` and `shortError` in `src/view-helpers.js` make the short forms from the route's sentences, so routes only ever write full sentences.
- `public/js/form-errors.js` moves focus to the first field with a problem and clears a field's red state as soon as the person changes it; the line goes when no marked field is left. Without JavaScript the line is the first thing in the form and the fields are already marked.
- The field app has its own copy of the same pattern in `public/app/`.

### Password fields (version 0.6)

Put the input and `passwordToggle('<input id>')` (from `src/view-helpers.js`) inside `<div class="password-field">`, and load `/js/password-toggle.js` (every admin page already does). The eye button starts hidden and the script shows it, so without JavaScript there is no dead button. It never submits the form, keeps the caret, and the field is hidden again when the form is sent.

### Send a public form in the background (version 0.6)

The Contact page's quick message stays on the page and shows its thank-you in the public pop-up. To do the same for another form: wrap it in `<div data-background-area>`, mark the `<form>` with `data-background-form`, and in the POST route answer requests that carry the header `X-Requested-With: srca-inquiry-dialog` with the `public/partials/inquiry-thanks` partial (give it `heading` and `steps`) and a fresh token in `X-Next-Token` on success, or the form partial alone with status 422 when there are problems. Requests without the header keep POST/Redirect/GET. `public/js/site.js` does the rest.

### Put a short form in a pop-up

Short add and edit forms open in a pop-up (version 0.3). Each is still written once, as a normal page. `public/js/admin-modal.js` is loaded on every admin page; its header comment is the full contract.

1. Write the form as a full page with its own GET route. Wrap the part to show in `<div data-modal-form>`. The page's `<h1>` becomes the pop-up title, or set `data-modal-title`.
2. Give the form's Cancel link `data-modal-cancel`.
3. Open it with an ordinary link: `<a href="/admin/..." data-modal>`. Add `data-modal-size="wide"` for a wider pop-up. Without JavaScript the link simply opens the page.
4. In the POST route keep POST/Redirect/GET with `req.flash`. On a validation error, render the same form page again with status 400; the pop-up shows it in place.

How it works:

- The script fetches the page, takes the `data-modal-form` part and shows it in one shared `<dialog>`. Saving posts the form in the background with the header `X-Modal: 1`.
- For those posts, a middleware at the top of `src/routes/admin/index.js` answers a redirect as JSON, `{ redirect: url }`, instead of a 302. Otherwise `fetch()` would follow the redirect itself and use up the one-time flash message before the person saw the page.
- After new content is put in a pop-up, the event `admin:content` is sent from it. Scripts that set up fields listen for it: `admin-editor.js` (the visual editor) and `admin-picker.js` (the searchable project picker).
- A `<dialog>` already in the page (opened with `data-open-dialog="id"`) gets the same head with a title and an X button, closes on Escape and on a click outside, asks first if a form in it has unsaved changes, and scrolls inside its rounded corners. Add `data-no-upgrade` to a dialog that must be left alone (the Site Management preview).
- Flash messages in the admin site get a dismiss button from the same script. `data-clear-query="name"` on an element removes that marker from the address, so a reload does not show a message again.

### Add a long text field with the visual editor

Put `data-rich-editor` on the `<textarea>` and include `views/admin/partials/editor-assets.ejs` on the page. `public/js/admin-editor.js` turns it into a Word-style editor (Toast UI Editor, vendored in `public/vendor/toastui/`, loaded only on admin editing pages). The value still saves as Markdown, and the server renders Markdown with raw HTML off (`src/services/markdown.js`). Without JavaScript the plain textarea is used. The editor also starts on a textarea that arrives inside a pop-up, as long as the page that opens the pop-up includes the editor assets.

### Change what Site Management can edit

Each page's sections are listed in `PAGE_SECTIONS` in `src/routes/admin/site.js`, the fields are defined in `src/admin/content-form.js`, and content is saved through `src/services/content.js`, which keeps versions in `cms.content_version` per page. The full-screen preview renders `views/admin/site/_preview-section.ejs`, which mirrors the public markup: if a public layout changes, change its twin there too.

### Add a table to Manage Data

Add one entry to the config file `src/admin/data-tables.js` with its columns, labels, field types, required fields and dropdowns. No new screens are needed. Projects and businesses have their own page (`src/routes/admin/projects.js`) but reuse this config for their add and edit forms.

### Add a migration

1. Run `npm run migrate:make -- short_name`.
2. Write `up` and `down`. Use schema-qualified names in raw SQL.
3. Run `npm run migrate`. Tell anyone sharing the development database first.

### Logo files (version 0.5)

`npm run brand:build` (`scripts/build-brand.js`) makes every file in `public/brand/` from the PNG set of the brand kit, `brand-kit/png/`. The build stops if a needed file is missing. On the teal bands (public top bar and footer, admin sidebar) the color horizontal logo sits on a small white chip (`.logo-chip`), because its dark lettering cannot be read on teal. Rounded artwork is used wherever the site draws the logo; the square icon is used only for the maskable manifest icon and the Apple touch icon, where the phone rounds it. Emails use the same transparent artwork (`logo-email`), and the email layout draws the white box around it (version 0.6; the copy with its own white background looked pasted on in dark mode). The field app's top bar uses `icon-color-bordered`, the color icon with a thin white border built into the picture. `views/partials/logo.ejs` is the one place a page includes the logo.

### Icon addresses (version 0.7)

Icon links go through `brandAsset('/brand/favicon.ico')` (in `app.locals`, from `src/services/brand-version.js`), which adds `?v=` and a short hash of the icon files. The field app's manifest is a static file, so `scripts/build-brand.js` writes the same version into its icon addresses; the test `v07-icons` fails if the two differ. Print a project's place with `placeName(village, province)` from `src/view-helpers.js`, never by joining the two by hand: either can be empty.

### Add text to the field app

1. Add the key and English text to `public/app/strings/en.js`.
2. Add the Pijin text to `public/app/strings/pis.js`. A missing key falls back to English.
3. Use it with `data-t="key"` in `views/app/shell.ejs` or `t('key')` in `app.js`. Never type visible text into a screen.

## Tests

| Command | What it does |
| --- | --- |
| `npm run test:regressions` | Every regression test in `tests/regressions/`, each against its own fresh copy of a private local PostgreSQL (`scripts/testdb.js`), never the shared database. Needs PostgreSQL 15 or newer installed on the computer (found through `PG_BIN`, `PATH`, or the usual install folders) and Google Chrome. Add words after `--` to run only matching files. |
| `npm run testdb -- <command>` | The private local database: `start`, `build`, `clone <name>`, `migrate <name>`, `url <name>`, `stop`, `destroy`. It listens on 127.0.0.1 port 54331, keeps its files in the temporary folder `srandc-testdb`, and rebuilds its template when the baseline, a migration or the seed changes. |
| `node tests/run-local.js <name> <script>` | Runs any script, such as an acceptance test, against a fresh local copy of the database. |
| `npm run test:field-sync` | Records 10 entries with photos offline in Chrome, reconnects, and checks nothing is lost or duplicated. |
| `npm run test:conflict` | A change request made offline that conflicts with a reviewer's edit. |
| `npm run test:handoff` | Publish a page update, approve a field entry and export the CRM, each within three clicks of the dashboard. |
| `npm run test:switch` | A person with an admin role and Field staff signs in through the field app, taps **Admin site**, and goes back through the sidebar, with no redirect loop and no lost entry. A field-only account opening `/admin` gets "Not allowed". |
| `npm run test:reset` | Forgot your password, end to end: request, read the link from the dev email output, reset, old password fails, new one works, the link cannot be reused, an unknown address gets the same page. Uses its own account, `reset.test@example.org`, which it leaves deactivated. Needs `EMAIL_MODE=dev`. |
| `npm run test:roles` | Where each demo account lands after sign-in, and that only Field staff can use the field app and its API. Changes nothing. |
| `npm run check:clone` | Proves the committed code runs from a fresh clone. |
| `npm run test:weight` | First-load size of the field app and every public page against the 1 MB budget. |
| `npm run test:slow3g` | Time until the heading and first paragraph are readable on an emulated slow 3G connection, against 5 seconds. See "Slow connections". |
| `node tests/shots.js <dir> <email> <password> <paths>` | Screenshots pages at phone and desktop widths. |
| `npm run ai:accuracy` | Runs AI triage on the sample inquiries and reports accuracy. |

In `EMAIL_MODE=dev` the sign-in code is printed to the server console and saved in `crm.email_message`. The HTML of every email is also written to `storage/dev-emails/`.

### One count for "waiting for review"

`whereWaitingForReview` and `countWaitingForReview` in `src/services/entries.js` define what is waiting: an entry whose review status is pending or conflict, or an entry with an undecided change request. The Field Entries Pending tab, its count, the sidebar badge and the dashboard number all use it. Change the rule there and nowhere else.

## Slow connections

The brief asks that pages used in the Solomon Islands are usable on slow 3G, with the main content readable within 5 seconds. `npm run test:slow3g` (`tests/slow-3g.js`) measures it.

**How it is measured.** Real Chrome at phone width (390 px) with an empty cache and Chrome's network limits switched on before the page is asked for: 400 kbit/s down and up, and 400 ms added to every request. "Readable" is the first moment the page's main heading and first paragraph are painted and visible, checked on every frame from inside the page. LCP is the browser's own Largest Contentful Paint. Bytes are everything transferred until the page finished loading. For the field app, sign-in is done at full speed and the limits go on for the first load of the app itself, with nothing cached.

Measured on December 3, 2026 (version 0.7, local test database with the demo data):

| Page | Readable | LCP | Bytes | Under 5 s |
| --- | --- | --- | --- | --- |
| Home `/` | 1.8 s | 1.7 s | 50 KB | Yes |
| About `/about` | 1.9 s | 2.5 s | 47 KB | Yes |
| Pillar page `/pillars/education` | 2.1 s | 2.6 s | 61 KB | Yes |
| Impact `/impact` | 2.1 s | 2.7 s | 101 KB | Yes |
| Stories `/stories` | 2.1 s | 2.5 s | 63 KB | Yes |
| Get Involved `/get-involved` | 2.0 s | 2.6 s | 42 KB | Yes |
| Contact `/contact` | 1.9 s | 2.4 s | 42 KB | Yes |
| Field app, first screen `/app/` | 3.1 s | 3.1 s | 89 KB | Yes |

What this does not show: it is Chrome's emulation on a fast computer talking to a server on the same machine. A real phone on a real network adds the time to reach the server (more for a visitor far from the AWS region), and a low-cost phone draws more slowly. The map tiles on Impact and photos lower on a page load after the text and are not part of "readable". The second visit to the field app is faster: its files then come from the phone.

## Known limits

- **Audit log size.** Each load of the Audit Log page scans the whole table three times: about 0.3 seconds at 500,000 rows, and a search 1.1 to 1.5 seconds. That is acceptable for this project. Add an index or a summary table before the log grows far beyond that.
- **Password hashing** stays on `bcryptjs`. The sign-in rate limit bounds the cost, and a native module complicates deployment.

See `docs/BUILD-REPORT.md` (first draft), `docs/BUILD-REPORT-v0.2.md` (version 0.2) and `docs/BUILD-REPORT-v0.3.md` (version 0.3) `docs/BUILD-REPORT-v0.4.md` (version 0.4) and `docs/BUILD-REPORT-v0.5.md` (version 0.5) for what is finished, what is not, and every `TODO:` left in the code.
