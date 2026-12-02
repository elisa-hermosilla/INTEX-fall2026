# Build report: v0.4

December 2, 2026. Written by Claude for the SR&C INTEX team, at the end of the v0.4 build.

All 14 phases in `project-instructions/v0.4/v0.4-instructions.md` are built: the redirect loop, the fixes for the 95 deep-test findings, and the document corrections. Two findings are deliberately not fixed (see "Known limits"). Every test passes: 1,532 regression checks in 58 files, and all six acceptance tests.

Three things need your attention first:

1. **The shared database is already migrated.** The approved plan said I would apply the migrations, so I did, on December 2: the two foundation migrations early in the build and the other seven at the end (`npm run migrate`, no reseed). Before the last seven I saved a backup to `project-instructions/v0.4/srandc_database_before_v0.4_migrations.sql` (not in Git). Afterwards every public page loaded against it. **Anyone still running v0.3 code against the shared database should move to `v0.4`.**
2. **Decisions to review** below lists the places where I chose something the instructions did not spell out, or departed from them. The main one: publishing a page skips the new confirm step when the only unpublished changes are your own.
3. **The horizontal logo is still not used.** Its artwork misspells "Association". This waits for v0.5, as agreed.

The work is on the git branch `v0.4` (nothing pushed, nothing merged). Earlier reports are unchanged.

## How the work was organized

The 14 phases touch the same files many times, so the work was split by area of the code, not by phase, as approved in the plan. Each area was built on its own branch and merged into `v0.4`. Commits are per area, not per phase; the table under "Findings" maps every finding to its commit.

| Stage | What | Commits |
| --- | --- | --- |
| 1 | Phase 1 (redirect loop), local test database, shared helpers, request plumbing | `5f57e5c`, `d00eadf`, `44e750b`, `a4e98bc`, `82d0116` |
| 2 | Area A: sign-in and accounts | `f0e7a49` (merge `61d6b6f`) |
| 2 | Area B: field app and its API | `bacb012`, `544ddcc` (merge `5fe7d96`) |
| 2 | Area C: entries, stories, consent, newsletter | `d70390e` (merge `6508cdf`) |
| 2 | Area D: dashboard, inquiries, contacts | `d52b93b` (merge `a56decd`) |
| 2 | Area E: Site Management, Manage Data, University Board, Audit Log, visual editor | `2ea2235`, `5156858` (merge `7776871`) |
| 2 | Area F: public site | `bd209fd`, `d33729d`, `f6f17a3`, `f01c815` (merge `27ca31c`) |
| 2 | Erase, sidebar count cache, inquiry follow-up recovery | `43e7e19` |
| 3 | Accessibility and wording sweep | `fa4e38e` |
| 4 | Documents (Phase 14), this report, version 0.4.0 | `2ffa8e2` |

## How to run it

Unchanged from v0.3 (`npm install`, `npm run dev`), plus:

- `npm run migrate` applies the nine v0.4 migrations. Never `npm run db:setup` on a database with data.
- `npm run test:regressions` runs every regression test against a throwaway local database. It needs PostgreSQL installed on the computer and never touches the shared database.
- `npm run cleanup` (try `npm run cleanup -- --dry-run` first) removes expired codes, invites and old sign-in rows. It should be scheduled; see `docs/runbook.md`.
- New settings: `TRUST_PROXY`, `DISPLAY_TIMEZONE`. The app now refuses to start on a bad setting. See the table in `README.md`.

## Test results

`npm run test:regressions`, on a throwaway local database: **1,532 checks passed, 0 failed, in 58 test files** (about 8.5 minutes). There is a regression test for every Critical and High fix and for each shared helper.

Acceptance tests, each on its own local database:

| Test | Result |
| --- | --- |
| `npm run test:conflict` (edit conflict) | 14 of 14 |
| `npm run test:field-sync` | 22 of 22 |
| `npm run test:reset` (password reset) | 18 of 18 |
| `npm run test:roles` | 13 of 13 |
| `npm run test:switch` (new: field app to admin and back) | 13 of 13 |
| `npm run test:handoff` (click counts) | 6 of 6 |

Other checks:

- **Page weight** (`npm run test:weight`): every public page is between 32 KB and 126 KB on first load, and the field app is 70 KB. The limit is 1 MB.
- **Fresh clone** (`npm run check:clone`): passed. The branch installs and loads from a clean copy.
- **Bad input:** 2,888 malformed requests across every route produced no server error.
- **Shared database:** after the migrations, 14 public pages and the health check all answered 200.

Two regression tests are sensitive to how busy the computer is when the whole suite runs at once (`a11y-02-reveal` and `sec-11-phone-cleared`, both browser tests with timing waits). Each passes when run alone. If one fails in a full run, run that file by itself before believing it.

## Findings

Status of every finding in `project-instructions/v0.4/test-findings.md`. "Test" means a regression test in `tests/regressions/` covers it.

### Security, consent and privacy

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| SEC-01 (Critical) | Fixed. A worker can only replace their own photo on their own entry. The recovery tool for photos hidden earlier is in the admin site. | `d00eadf`, `d70390e` | `sec-01-02-photos` |
| SEC-02 | Fixed. Photos added after approval wait for review. | `d00eadf`, `bacb012`, `d70390e` | `sec-01-02-photos`, `sec-02-photo-review` |
| SEC-03 | Fixed. One spelling per address; the form check is on by default. | `d00eadf` | `sec-03-csrf` |
| SEC-04 | Fixed | `f0e7a49` | `sec-04-set-password-links` |
| SEC-05 | Fixed. See "Erase" under decisions. | `43e7e19` | `sec-05-erase` |
| SEC-06 | Fixed | `d00eadf` | `sec-14-passwords-and-codes` |
| SEC-07 | Fixed | `2ea2235` | `sec-07-editor-html` |
| SEC-08 | Fixed | `f0e7a49` | `sec-08-lockout` |
| SEC-09 | Fixed | `f0e7a49` | `sec-09-role-escalation` |
| SEC-10 | Fixed | `f0e7a49` | `sec-10-parallel-codes`, `sec-10-parallel-passwords` |
| SEC-11 | Fixed, server and phone | `f0e7a49`, `bacb012`, `544ddcc` | `sec-11-trusted-devices`, `sec-11-phone-cleared` |
| SEC-12 | Fixed (`TRUST_PROXY`) | `d00eadf` | none; depends on the real load balancer |
| SEC-13 | Fixed | `d00eadf` | `sec-03-csrf` |
| SEC-14 | Fixed, with one open point (failed sign-ins, below) | `d00eadf`, `82d0116`, `f0e7a49`, `bd209fd`, `2ffa8e2` | `sec-14-passwords-and-codes`, `sec-14-public-forms`, `load-07-audit-protection` |

### Sign-in and moving between the apps

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| AUTH-01 | Fixed (Phase 1) | `5f57e5c` | `auth-01-redirects`, `npm run test:switch` |
| AUTH-02 | Fixed. Admins see a "Locked" badge and an Unlock button. | `f0e7a49` | `sec-08-lockout` |
| AUTH-03 | Fixed | `d52b93b`, `27ca31c` | `crm-11-small-items` |
| AUTH-04 | Fixed | `f0e7a49`, `d00eadf` | `site-07-users-access` |

### Bad input (Phases 4 and 5)

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| ERR-01 to ERR-07 | Fixed through one set of helpers in `src/validation.js`, used by every route | `d00eadf` and each area commit | `err-fuzz` (2,888 bad requests to every route, no server error), `err-04-06-field-api` |
| Double submits and stale forms (Phase 5) | Fixed through `src/services/submit-once.js` and `src/services/stale.js` | `d00eadf` and each area commit | `pub-03-double-submit`, `crm-04-stale-and-double-sends`, `stories-slugs-stale`, `npm run test:conflict` |

### Public site

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| PUB-01 | Fixed | `bd209fd` | `pub-01-form-limit` |
| PUB-02 | Fixed | `bd209fd`, `f01c815` | `pub-02-popup-browser` |
| PUB-03 | Fixed | `bd209fd` | `pub-03-double-submit` |
| PUB-04 | Fixed | `bd209fd`, `d33729d` | `pub-04-public-numbers` |
| PUB-05 | Fixed | `bd209fd` | `pub-05-exchange-rate` |
| PUB-06 | Fixed | `bd209fd`, `f6f17a3`, `d70390e` | `pub-06-public-site`, `load-04-stories` |

### Dashboard, inquiries and contacts

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| CRM-01 | Fixed. See "Sidebar badge" under decisions. | `d52b93b` | `crm-01-numbers` |
| CRM-02 | Fixed with SEC-05 | `43e7e19` | `sec-05-erase` |
| CRM-03 to CRM-06 | Fixed | `d52b93b` | `crm-04-stale-and-double-sends`, `crm-05-08-popups`, `crm-06-tab-links` |
| CRM-07 | Fixed (`DISPLAY_TIMEZONE`, file name `sr-c-contacts-...csv`) | `d52b93b`, `d00eadf` | `crm-07-csv-days` |
| CRM-08 to CRM-11 | Fixed | `d52b93b` | `crm-05-08-popups`, `crm-09-not-spam`, `crm-10-export-choices`, `crm-11-small-items` |

### Entries, stories, consent and the newsletter

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| ENT-01 | Fixed | `d70390e` | `ent-01-newsletter-figures` |
| ENT-02 | Fixed | `d70390e` | `ent-02-parallel-decisions` |
| ENT-03, ENT-10, ENT-11 | Fixed | `d70390e` | `ent-03-10-11-entries` |
| ENT-04, ENT-05 | Fixed | `d70390e`, `bacb012` | `ent-04-05-consent` |
| ENT-06, ENT-07, ENT-08 | Fixed | `d70390e` | `ent-06-07-newsletter-text` |
| ENT-09 | Fixed. The send runs in batches and checks each subscriber again before sending. | `d70390e` | `ent-09-newsletter-send` |

### Site management, University Board, users, Manage Data, Audit Log

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| SITE-01 | Fixed | `2ea2235` | `site-01-markdown-fields` |
| SITE-02 | Fixed | `2ea2235` | `site-02-roundtrip` |
| SITE-03, SITE-04 | Fixed. See "Publishing" under decisions. | `2ea2235`, `43e7e19` | `site-03-04-publish` |
| SITE-05 | Fixed | `2ea2235` | `site-05-university-board` |
| SITE-06 | Fixed | `2ea2235` | `site-03-04-publish` |
| SITE-07 | Fixed | `f0e7a49` | `site-07-users-access` |
| SITE-08, SITE-09 | Fixed | `2ea2235`, `f0e7a49` | `site-09-manage-data`, `site-00-screens-load` |

### Field app

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| APP-01 | Fixed | `bacb012` | `app-01-edit-after-upload` |
| APP-02 | Fixed | `bacb012` | `app-02-shared-phone` |
| APP-03, APP-04 | Fixed | `bacb012`, `544ddcc` | `app-03-04-needs-attention` |
| APP-05, APP-06, APP-07 | Fixed | `bacb012`, `544ddcc` | `app-05-07-field-app-details`, `npm run test:field-sync` |

### Accessibility and wording

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| A11Y-01, A11Y-08 | Fixed | `2ea2235` | `a11y-01-editor-keyboard` |
| A11Y-02, A11Y-03, A11Y-04 | Fixed | `bd209fd`, `d33729d` | `a11y-02-reveal` |
| A11Y-05 | Fixed. One limit: see below. | `fa4e38e` | `a11y-05-07-txt-02-sweep` |
| A11Y-06 | Fixed | `bd209fd`, `fa4e38e` | `a11y-05-07-txt-02-sweep` |
| A11Y-07 | Fixed for every form that shows its errors on the form. Two reject notes still answer with a message at the top of the page (below). | each area commit, `fa4e38e` | `a11y-05-07-txt-02-sweep` |
| A11Y-09 | Fixed | `bd209fd`, `bacb012`, `fa4e38e` | partly, in the files above |
| TXT-01 | Fixed | `bd209fd` | `pub-06-public-site` |
| TXT-02 | Fixed, with three small exceptions (below) | each area commit, `fa4e38e` | `a11y-05-07-txt-02-sweep` |
| TXT-03 | Fixed | `bd209fd` | none |

### Load and robustness

| ID | Status | Commit | Test |
| --- | --- | --- | --- |
| LOAD-01 | Fixed | `d00eadf` | `load-01-pool` |
| LOAD-02 | Fixed | `bd209fd`, `d33729d` | `load-02-project-photos` |
| LOAD-03 | Fixed | `2ea2235`, `d00eadf` | `site-05-university-board` |
| LOAD-04 | Fixed | `bd209fd` | `load-04-stories` |
| LOAD-05, LOAD-06 | Fixed | `d00eadf` | `load-01-pool` |
| LOAD-07 | Fixed | `82d0116` | `load-07-audit-protection`, `crm-01-numbers` |
| LOAD-08 | Fixed | `43e7e19` | `load-08-13-badges-followups` |
| LOAD-09 | Fixed | `d70390e`, `2ea2235`, `f0e7a49` | `stories-slugs-stale`, `site-00-screens-load` |
| LOAD-10 | **Not fixing** (agreed) | | |
| LOAD-11 | Fixed | `d00eadf` | `sec-01-02-photos` |
| LOAD-12 | Fixed | `d52b93b` | `crm-04-stale-and-double-sends` |
| LOAD-13 | Fixed | `43e7e19` | `load-08-13-badges-followups` |
| LOAD-14 | Fixed | `d70390e` | `ent-09-newsletter-send` |
| LOAD-15 | Fixed, except the audit log scan (**not fixing**, agreed) | `d00eadf`, `82d0116`, `bacb012`, `f0e7a49` | `000-setup` |

### Documents (Phase 14)

Every statement listed in section 12 of the findings was checked against the code as it is now and corrected in `docs/threat-model.md`, `docs/admin-guide.md`, `docs/field-app-guide.md` and `project-instructions/decisions.md`. `README.md`, `docs/runbook.md` and `docs/technical-guide.md` describe the new settings, commands, migrations and background work. Commit `2ffa8e2`.

## Decisions to review

These are the places where I made a call. Tell me if you want any changed.

1. **Publishing a page (SITE-04).** The instructions say to show a confirm step listing every section with unpublished changes before publishing. Built as written, publishing took 4 clicks, over the 3-click rule. I made one exception: when the only unpublished changes are your own, in the section on your screen, Publish goes live at once (3 clicks). In every other case the confirm step appears. To always show it, remove the short block marked SITE-04 in `save()` in `src/routes/admin/site.js`.
2. **CSV export is 3 clicks** (Inquiries, Export CSV, then "Export This View" or "Export All Contacts"), because CRM-10 asked for the choice.
3. **Sidebar badge (CRM-01).** The Inquiries badge now counts your own open assigned inquiries, the same list the item opens. Before, it counted every open inquiry.
4. **Erase (SEC-05).**
   - The contact becomes "Erased contact", closed and read-only, with no owner, organization or country.
   - The name, email and phone are removed from email subjects, system notes, the audit log and university applications (team name, university and proposal become "Erased").
   - The search covers the full name, "Last, First", the email, the phone, and the first and last name as whole words when they have three letters or more. A nickname or a misspelling in free text is not found.
   - The audit log is rewritten only inside the erase, through the one exception the database allows, and a new entry records how many entries were rewritten.
   - The organization is kept. If it has no contacts left, the page offers once to archive it.
5. **Inquiry follow-up recovery (LOAD-13).** An auto-reply that was tried and failed is not retried by the recovery; the contact's notes say "Auto-reply failed". Retrying every 10 minutes for a day would fill the email log while the mail service is down. On the first start after this version goes live, any inquiry from the last 24 hours with no auto-reply on record gets one.
6. **Sidebar counts (LOAD-08)** are cleared after any change made through the app in the same copy of the app. With two copies running, a badge can be up to 30 seconds old on the other copy.
7. **Admin menu on phones (A11Y-05).** The menu is now closed in the page itself and opened by CSS on wide screens. A desktop browser from before 2024 with JavaScript turned off would show the menu closed, with a button to open it.
8. **Title Case (TXT-02)** was applied to buttons, tabs and sidebar items. Three kinds of text were left in sentence case on purpose: links inside sentences ("Back to..."), buttons that carry a person's name ("Withdraw consent for Mary"), and the Pijin button text in the field app.
9. **The name typed on a repeat inquiry** is stored on the inquiry (SEC-14) and shown on the inquiry page as "Name on this inquiry" when it differs from the contact's name. The contact's name is never changed by a new inquiry.
10. **Commits are per area, not per phase**, as approved in the plan.

## Open points

Small things that are not finished or need a decision. None blocks a demo.

- **Reject notes (A11Y-07).** Rejecting an entry or a change request with no note answers with a message at the top of the page after a redirect, not with the shared error summary on the form. Changing it means changing how those two actions respond.
- **Privacy policy retention.** The public policy says "sign-in and audit logs are kept for 2 years" (the wording given in TXT-01). The cleanup script removes old sign-in rows, but audit log entries can never be deleted (SEC-14). Either the policy wording or the rule needs to change.
- **Failed sign-in entries** in the audit log keep the email address that was typed, also for addresses with no account (never the password). Confirm that is what you want.
- **"Record consent again"** is allowed for anyone who may review entries, not by a separate admin-and-editor rule. Today those are the same people.
- **Session ended on a phone (SEC-11).** The instructions say the phone uploads unsynced work and then clears itself. The server refuses uploads from an ended session, so the phone keeps unsynced entries, clears everything else, and uploads them after the next sign-in.
- **The email log** (`crm.email_message`) is never cleaned up. The cleanup script covers codes, invites, sign-in rows and form tokens only.
- **Seed text** still has the `TODO(team)` items from earlier versions (board members, partner companies, tax status). One `TODO` in `src/services/donor-updates.js` notes that a bare number from 1900 to 2099 in newsletter text is read as a year.

## Known limits (not fixing, as agreed)

- **LOAD-10:** password hashing stays on `bcryptjs`. The sign-in rate limit bounds the cost, and a native module complicates deployment.
- **Audit log at 500,000 rows:** each load of the Audit Log page scans the table (about 0.3 seconds; a search 1.1 to 1.5 seconds). Acceptable for this project; noted in the technical guide.
- **Horizontal logo:** waits for corrected artwork in v0.5.

## Open risks: not tested

From section 14 of the findings. None of these could be tried on this computer.

- **Production settings:** secure cookies, the HTTPS redirect, HSTS and hidden error details were read in the code or tried on one production-mode instance, not on a real deployment.
- **AWS:** Amazon SES, S3, the load balancer and the real database role. `TRUST_PROXY` (SEC-12) must match the real load balancer, and the audit log trigger can be switched off by the database owner, so the app's database role should not own the tables.
- **The real AI model.** Everything ran in mock mode. Prompt injection through inquiry text and real AI timeouts were not tried.
- **Real phones and other browsers:** all browser work was desktop Chrome with phone-sized windows. No real Android phone, no Samsung Internet, Safari or Firefox, no real install prompt, no background sync with the app closed.
- **Screen readers.** Accessibility was checked with keyboard-only scripts and measurements.
- **Real mail programs** and real Excel for the CSV.
- **Speed in any absolute sense:** one laptop with a local database.
- **A real cross-site attack** for SEC-03 (shown with direct requests only).
- **A truly full phone, or an out-of-memory crash.**

## Database changes (update the ERD)

Nine migrations in `src/db/migrations/`, applied with `npm run migrate`. `docs/runbook.md` has one line on each.

| Migration | Main changes |
| --- | --- |
| `20261204000100_v04_foundation` | `core.form_submission` (one-time form tokens) |
| `20261204000150_v04_photo_review` | `core.photo.needs_review`, `reviewed_at`, `reviewed_by`; `report.v_publishable_photo` |
| `20261204000200_v04_accounts` | `core.staff_user.failed_sign_ins`, `failed_since`, `locked_until`; `core.trusted_device.last_used_at` |
| `20261204000300_v04_field_app` | an index on `core.sign_in (session_sid)` |
| `20261204000400_v04_entries_newsletter` | `core.photo.no_people`; `field.field_entry.edited_after_approval_at` and `_by`; newsletter status "sending" with `updated_at`, `sent_by`, `sent_at`, `send_heartbeat_at`; new table `cms.story_slug_history`; `report.v_publishable_photo` and `report.v_public_story` |
| `20261204000500_v04_crm` | no structure change: one-word names stored with "-" as the last name now have an empty last name |
| `20261204000600_v04_site` | `cms.content_version.base_data`, `field_log`, `edit_no`; `uni.application_score.max_points`; an `updated_at` column and trigger on the Manage Data tables |
| `20261204000700_v04_public` | `crm.inquiry.submitted_name`; unique organization name (ignoring capitals); one application per team per problem; indexes; rewritten report views and the new `report.v_people_employed_by_month` |
| `20261204000800_v04_overdue_and_audit_protection` | faster `report.v_overdue_inquiry`; a trigger that makes `core.audit_log` append-only |

Two migrations change existing rows. `20261204000700` merges organizations whose names differ only by capitals into one (their contacts move to the one that is kept) and corrects the Home mission text. `20261204000500` replaces the "-" last-name placeholder with an empty last name. Everything else adds columns, tables, indexes or views.

## What I need from you

1. Read "Decisions to review" and "Open points" and tell me what to change.
2. Tell teammates the shared database now has the v0.4 structure, so they should work from the `v0.4` branch.
3. Schedule `npm run cleanup` when the app is deployed (weekly is enough).
4. Set `TRUST_PROXY` and `DISPLAY_TIMEZONE` for the deployment (see `README.md`).
5. Corrected horizontal logo artwork, for v0.5.
6. OneDrive may ask about deleted files again, because this build created and removed temporary folders. Choose **Delete**.
