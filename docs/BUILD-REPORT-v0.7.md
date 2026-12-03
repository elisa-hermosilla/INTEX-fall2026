# Build report: v0.7

December 3, 2026. Written by Claude for the SR&C INTEX team, at the end of the v0.7 build.

Every item in `project-instructions/v0.7/v0.7-instructions.md` is built: the "Stats last updated" line on Home, the named contact person, the AI Triage Accuracy card, the third cookie in the privacy policy, the starter admin password out of the repository, the slow 3G measurement, the full SQL script, and the brand note. The regression suite and all six acceptance tests pass, with no failures.

Five things to know first:

1. **The starter admin account is still active on the shared development database, and its old password is public.** The password was in the repository and stays in the Git history. I removed it from the files but, as instructed, changed no account in any database. Deactivate `admin@example.org` on the shared database and on AWS (or confirm it has a new password). Steps are in the runbook under "Create the first admin".
2. **AWS has a small database update.** Run `project-instructions/v0.7/srandc_database_v0.6_to_v0.7.sql`. It adds four text rows for the contact person and re-grants read access on the report views; no tables or columns change. Either order with the code works; running it first is the tidy way. I did not touch AWS.
3. **The contact person is a placeholder:** "Name to come", "Office Manager", the office email. Replace it in Site Management, Contact, Contact person, then publish.
4. **The shared database has both v0.7 migrations.** I backed it up first (`project-instructions/v0.7/srandc_database_before_v0.7_migration.sql`, not in Git), then ran `npm run migrate`, no reseed.
5. **One fix was not on the list.** While checking the full SQL script I found that a v0.4 migration had dropped the database roles' read access to one report view. It is fixed by a second small migration; see "A fault found on the way".

The work is on the git branch `v0.7` (made from `v0.6`; nothing pushed, nothing merged into `main`). Earlier reports are unchanged.

## How the work was organized

| Who | Model | Work | Commits |
| --- | --- | --- | --- |
| Main session | Fable | Everything | `968ff64`, `e4b28a6`, and the commit that holds this report |

**What I changed from the agent guidance, and why.** No build agents. The eight items are small and share files (the seed, the docs, the AWS script), so doing them one after another in the main session was quicker and safer than briefing agents this close to the deadline. Tests ran in the background meanwhile.

## How to run it

Unchanged from v0.6. `npm run migrate` applies the two new migrations. Two new commands:

- `npm run create-admin` creates an admin account (for the first admin of a new database).
- `npm run test:slow3g` repeats the slow 3G measurement.

## Test results

All tests ran on throwaway local databases.

`npm run test:regressions` on the final code: **1,970 checks passed, 0 failed, in 75 test files.** The browser test that failed now and then in earlier versions (`sec-11-phone-cleared`) passed in this run; its cause was never found, so it may fail again on a busy computer.

| Acceptance test | Result |
| --- | --- |
| Field sync (10 entries with photos in airplane mode) | 22 of 22 |
| Edit conflict | 14 of 14 |
| Switch apps | 13 of 13 |
| Password reset | 18 of 18 |
| Roles | 13 of 13 |
| Handoff (publish and CSV in 3 clicks) | 6 of 6 |

- **Page weight:** public pages are 42 to 139 KB on first load and the field app is 84 KB, the same as v0.6. The limit is 1 MB.
- **Slow 3G:** all eight pages readable in under 5 seconds (table below).
- **Fresh clone** (`npm run check:clone`): passed.
- **AWS update script:** tried on a local database put back to the v0.6 state. It adds the four rows and records both migrations, `npm run migrate` then reports nothing to do, and a second run is refused.
- **Full SQL script:** run on an empty local database; see "Full SQL script".

New regression tests: `v07-pages` (31 checks: contact person, Home line, accuracy card) and `v07-create-admin` (12 checks).

## What was built

### Home: "Stats last updated on MM/DD/YYYY"

One small line in the bottom-right corner of the results band, under the four numbers. The date is the latest approval date of the approved field entries, the same source as the as-of dates on the pillar and business pages. It is left out when nothing is approved. On a phone it sits under the link, aligned right. Its contrast on the teal band is above 4.5:1 (checked in the test).

### Contact page: named contact person

- A "Contact person" block at the top of the first card: name, role, email, and a phone if one is saved. The office details stay below it, because the footer and the emails use them.
- Four new text blocks on the Contact page, edited under Site Management, Contact, Contact person, with draft, preview, publish and history like every other section. The email and phone are checked like the office ones.
- An empty name hides the whole block; an empty phone hides the phone line.
- **Placeholder to replace (`TODO(team)`):** "Name to come", "Office Manager", `solomonriseandcare@gmail.com`, no phone.

### Admin dashboard: AI Triage Accuracy

One card, admins only. It shows how many AI-triaged inquiries staff reviewed in the last 90 days and four percentages: how often staff kept the AI's suggestion for type, pillar, spam and owner. Under it: "Based on N reviewed inquiries since MM/DD/YYYY." With fewer than 5 reviewed it says "Not enough reviewed inquiries yet." No chart, table, filter or page.

- It is one query on `crm.ai_triage`; no view was added.
- An inquiry counts once staff made the final choice (accepted the triage, changed it, assigned an owner, or marked spam). A failed AI call leaves no triage row, so it is never counted.
- "Owner" means staff picked the owner the AI suggested.
- **The demo data has no triage rows**, so on a freshly seeded database the card says "Not enough reviewed inquiries yet." It fills in as real inquiries are triaged and reviewed.

### Privacy policy: three cookies

`docs/privacy-policy.md` (which the public Privacy page shows) now lists `srca.at` with the other two: what it is for, that it lasts 4 hours, and that it holds no personal details. The old sentence "Visitors who only read the site and send a form get no cookies from us" was replaced; it is still true for the inquiry and contact forms, but the sign-in and password pages do set `srca.at`. There is no Pijin policy. The policy is not stored in the seed, so nothing changed there.

### Starter admin password

- `db/srandc_database.sql` no longer creates the starter admin, and the comment with its password is gone. A new database starts with no accounts.
- `npm run create-admin` (`scripts/create-admin.js`) creates an admin. It asks for the first name, last name, email and password (typed twice, not shown), applies the same password rules as the admin site, refuses an email that already has an account, and writes an audit entry. The password is never taken from the command line and never printed.
- The password is also gone from `README.md`. The runbook's "Create the first admin" section is rewritten and says what to do about the old account.
- A test checks that no tracked file contains the old password.
- **Still there, and why:** the Git history (it cannot be removed without rewriting history, which I was not asked to do), and three hand-in files outside Git under `project-instructions/DB/` (`srandc_database.sql`, `SR&C_Database_Documentation.md`, `erd_tools/`). I left those because they are class deliverables; the new full script replaces the SQL one.
- No account in any existing database was changed.

### Slow 3G

`tests/slow-3g.js` loads each page in Chrome at phone width with an empty cache and the network limited to 400 kbit/s and 400 ms delay. "Readable" is when the main heading and first paragraph are visible.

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

No page failed, so nothing was changed. The method and its limits are in `docs/technical-guide.md`, "Slow connections". The main limit: this is Chrome's emulation with the server on the same computer, not a real phone on a real network.

### Full SQL script (IS 402)

`project-instructions/v0.7/srandc_database_v0.7_full.sql`: 222 KB, about 3,700 lines.

- **What it holds:** 6 schemas, 63 tables, 12 report views, 6 functions, 31 triggers, 120 indexes, 112 foreign keys, the stored descriptions of tables and columns, the two database roles with their grants, and 655 rows of starter and demo data in 46 tables. A header says what it is and how to run it; one comment line sits above each schema and each table.
- **How it was made:** from a local database built the normal way (baseline, 18 migrations, demo seed), dumped with `pg_dump` and tidied by a small script. The tables for sessions, sign-in codes, the email log, the audit log and the AI call log are created empty.
- **Accounts:** the five demo accounts, all `@example.org`. No password appears in a comment (the generator stops if one does).
- **How it was checked:** run with `psql` on an empty local database (PostgreSQL 18). Then:
  - `npm run migrate` reports "Already up to date" and `npm run db:check` passes;
  - every table has the same number of rows as the source, and a data dump of the two databases has the same lines;
  - a structure dump of the two is the same except 15 CHECK constraints that PostgreSQL prints in a different but equal form after a reload;
  - the app starts against it: the roles acceptance test passes (13 of 13) and all 16 pages of the page weight check answer 200.
- **Not checked:** PostgreSQL versions older than 18. The script avoids the one setting that needs version 17, and should load on 15 and newer.
- The photo and document files are not in it; the rows point at files in the storage folder.

### Brand note

`project-instructions/Logos/Logos redone/SRC-complete-brand-assets/BRAND.md` (outside Git): ownership, which logo version goes where, clear space and smallest sizes, colors and fonts, photo style, and cultural fit. The fonts lines in both `color-scheme.md` files now say what the site does: Georgia for headings, the device's own font for text, no downloads.

**For the team to check:** the smallest sizes (140 px full, 96 px compact, 32 px icon) and the clear-space rule are my suggestions, based on the sizes the site uses. Nobody on the design side has confirmed them. The cultural fit text follows the wording in the instructions.

### Added after this report: the dashboard (Dec 3)

Changes Jared asked for after the build. No database change.

- **Four new widgets**, chosen by Jared from a list of ideas:
  - **Entries to review:** entries waiting for review, oldest upload first. Same rule and number as the tile, the sidebar badge and the Pending tab.
  - **Inquiries by status:** a count for each of the five statuses, each a link to the inbox filtered to it. Each count is made with the inbox's own filter.
  - **University board to-do:** applications waiting for a decision and progress reports waiting to be accepted, using the University Board's own two queries.
  - **Field staff last sync** (admins only): active field workers, longest without a sync first. Never synced, or not for 7 days, is flagged with an icon and words.
- **Lists show 5 rows and scroll inside the widget.** The link at the bottom is outside the scroll area, so it is always there. A list loads up to 50 rows (it was 10). The height of 5 rows is measured by a small script, because rows differ in height; without JavaScript the list is about 5 rows tall and still scrolls.
- **Packed layout.** The widgets are in CSS columns, so a widget sits directly under a short one. They read down the first column, then the next, which is different from the old left-to-right rows.
- **The red "The AI service failed" notice is gone** (it was added in v0.6). In its place the AI Triage Accuracy widget ends with "AI Triage was successful X out of Y times in the past 24 hours (Z%)", or "No AI Triage calls in the past 24 hours." It keeps a link to the AI call log.
  - It counts triage calls only. The old notice also counted failed draft replies and newsletter drafts, and showed the latest error message; those are now only in the AI call log.
  - It is plain text at the bottom of the last widget, so a failing AI is easier to miss than with the red notice.
- **Something the demo data shows:** the seed gives no field worker a sync time, so on a fresh database all of them say "Never synced" until they open the field app.

- **AI Triage Accuracy:** the four percentages are a 2 by 2 grid (Type and Pillar above Spam and Owner).

Tests: new `v07-dashboard` (33 checks). Two older tests were updated for the changes: `crm-01-numbers` (a widget lists up to 50 rows) and `v06-followup-once` (the new line in place of the red notice).

### Added after this report: no "null" on screen, and icon versions (Dec 3)

**"null" for an empty village.** The field app printed "null, Guadalcanal" for a project with no village, on Home and on the project screen. The same join was in two more places: the impact map's list and pin pop-up also printed "null", and the public project, pillar and business pages printed ", Guadalcanal" with a stray comma.

- All of them now use one rule: show only the parts that exist (`placeName` in `src/view-helpers.js`, and the same small function in the field app).
- New test `v07-no-null-text` (47 checks) empties every optional field it can (village, dates, descriptions, phone, organization, owner, GPS, notes) and then reads 16 public pages, 22 admin pages and 5 field app screens for the words "null", "undefined", "NaN" and "Invalid Date", and for stray commas. With the fix taken out it fails 14 checks; with it, none. It found no other page with the problem.
- What the test does not cover: pop-up forms, emails, the CSV export, and screens it does not open (for example the field app's later entry steps with data typed in).

**Icons.** Jared's device showed an older app icon than a teammate's, on the same AWS site. Both get the same files, so the difference is what each device had stored: browsers keep a tab icon for a long time, and an installed app keeps the icon it was installed with.

- The icon addresses now carry a version, a short hash of the icon files (`src/services/brand-version.js`): the three icon links in the head of every page, and the three icons in the field app's manifest. New artwork changes the addresses, so browsers ask again, and a changed manifest is what makes Android and desktop Chrome refresh an installed app's icon. `npm run brand:build` writes the version into the manifest.
- New test `v07-icons` (12 checks): the pages and the manifest use the same version and the files are served at those addresses.
- **This only helps once v0.7 is on AWS**, and an iPhone never updates the icon of an app already on the home screen: remove it and add it again. Until then, on the device that shows the old icon: press Ctrl+F5 on the site for the tab icon, and remove and reinstall the field app.
- **Not changed:** the artwork. The installed-app icons `icon-192.png` and `icon-512.png` have transparent rounded corners on purpose (v0.5); the maskable icon (Android) and the Apple icon are on solid white. A desktop computer uses the first kind, so an app installed from desktop Chrome has transparent corners while the same app on a phone has a white background. If that is the difference Jared saw, the fix is to build those two from the white-background artwork; say so and I will change it.

**Tests after all the additions above.** The full regression suite ran on the final code: 2,015 checks passed in 78 test files, and two of my own test files were wrong. `v06-followup-once` did not start (a variable named twice when I rewrote its checks for the new line), and one check in `v07-pages` still expected no link in the accuracy widget. Both were corrected and pass when run by themselves (42 and 31 checks); the full suite was not run a third time after that. The six acceptance tests pass (field sync 22 of 22, edit conflict 14 of 14, switch apps 13 of 13, password reset 18 of 18, roles 13 of 13, handoff 6 of 6), the page weights are unchanged (field app 84 KB), and the fresh clone check passes.

### Added after this report: the photo step and the search box (Dec 3)

In the field app's entry form, step 3 (who is in each photo), adding a name or taking one off put the cursor in the search box every time. On a phone that opens the keyboard after each tap.

- Now a tap changes nothing about the search box: it stays active if it was and stays inactive if it was not.
- For someone using a keyboard, the button they pressed disappears, so the focus moves to the button that took its place, not into the search box.
- Tests: five new checks in `v06-field-steps` (92 in all). The eight field app regression files (207 checks) and the offline sync acceptance test (22 of 22) pass. The full suite was not run again for this change.
- Checked in desktop Chrome at phone size only. Whether the keyboard stays closed on a real Android phone or iPhone is not confirmed.

### Added after this report: the search box and the phone keyboard (Dec 3)

On step 3 of the entry form, a phone's on-screen keyboard covered the search box's list of names.

- On a touch screen, tapping the search box now scrolls it up to just under the app's top bar, so the box and the first names stay above the keyboard. The page gets extra room at the bottom while the box is active, so a short page can scroll that far. On a computer nothing moves.
- New test `v07-photo-search` (7 checks). The test browser has no on-screen keyboard, so it checks where the box ends up, not that a keyboard misses it. **Needs one try on a real phone.**
- **If a change to the field app does not show up when testing:** the app keeps its files on the device and only switches to a new version after every tab or window of the app has been closed and opened again. A plain reload keeps the old version.

### Added after this report: the current owner comes first in AI triage (Dec 3)

**What was wrong.** The AI picked an owner for every inquiry, also when the contact already had one. Nothing changed who owned the contact, but the triage card on the inquiry page then named a different person from the Owner card beside it, and pressing Accept recorded the AI's pick as the final owner although the real owner was someone else.

**Now the current owner takes precedence:**
- When triage runs for a contact that already has an owner (a returning contact, or staff assigned one before the AI answered), the triage puts that owner forward. The AI's own pick is used only for a contact nobody owns.
- An older suggestion that names someone else is shown as "(current owner; the AI suggested ...)", with the real owner first.
- Accept records the contact's real owner. Where that differs from the suggestion it is logged as "Changed by staff". Accept still assigns nobody.
- New test `v07-triage-owner` (12 checks); the CRM and AI regression files pass with it (450 checks in 12 files). The full suite was not run again.

**Side effect to know:** in the AI Triage Accuracy widget, the Owner figure now counts an inquiry from an already-owned contact as "kept", because the suggestion is the owner it already had. The figure will read a little higher than the AI's own picks deserve.

## A fault found on the way

The v0.4 migration `20261204000700_v04_public` dropped and re-created `report.v_business_monthly_revenue`. Dropping a view drops its grants, and the migration did not give them back. So the roles `srandc_app` and `srandc_readonly` could read every report view except that one.

- **Who it affects:** only a database where the app signs in as `srandc_app` (the least-privilege role). There the business pages and the Impact charts would fail with "permission denied". Where the app signs in as the owner of the tables, nothing shows. AWS works today, so the app there is most likely signing in as the owner.
- **Fix:** migration `20261207000200_v07_view_grant` grants read access on all report views to both roles again, skipping a role that does not exist. It is in the AWS script too.
- **Worth knowing for IS 404:** if the handoff document says the app uses a least-privilege database role, check which role the AWS app really signs in with.

## Decisions to review

1. **The baseline creates no account at all.** The other choice was to keep the starter account with a password set from a setting. A script that asks was simpler and leaves nothing to forget.
2. **The contact person is a second set of fields**, not a change to the office fields.
3. **"Since MM/DD/YYYY" on the accuracy card** is the start of the 90 days, not the date of the oldest reviewed inquiry.
4. **The accuracy card rounds to whole percents** and needs at least 5 reviewed inquiries.
5. **Slow 3G pass or fail is judged on "readable"** (heading and first paragraph visible), with LCP reported beside it.
6. **The full SQL script keeps the stored table and column descriptions** (205 `COMMENT ON` lines), so the database it builds is the same as the real one. They are in one section at the end.
7. **The view grant fix** was not on the list (see above).

## Open risks: not tested

- **AWS:** nothing in this version was run there.
- **A real phone and a real slow network:** the 3G figures are Chrome's emulation.
- **The full SQL script on PostgreSQL 15, 16 or 17**, and on RDS.
- `npm run create-admin` was tested with piped answers (the automated test) and not typed by hand at a Windows terminal, where the hidden password prompt is used.
- Everything listed in the v0.4, v0.5 and v0.6 reports still stands.

## Gaps from the requirements check that this version does not cover

From `project-instructions/v0.7/requirements-status.md`. Left open on purpose; the instructions list which gaps to fix.

- **Handed in separately by the team:** the normalization spreadsheet, the ERD (it predates the current tables), the IS 401 boards, the IS 404 PDF and handoff documentation (trust summary, feature lists, architecture diagram, traffic flow, roles and grants), the AI disclosure statement (10 open TBDs in `docs/ai-disclosure.md`), the presentation.
- **Brand:** SVG, PDF and editable source files of the logo (PNG only).
- **Backups:** no record of automated daily backups or of a tested restore.
- **Research on conditions in Honiara and the provinces:** nothing written.
- **Handoff test with a real staff member**, and the three airplane-mode runs on a real phone (the two OKR key results).
- **Email:** SPF, DKIM and DMARC set up and tested for SRCA's domain.
- **Documents with open TBDs:** running costs (22), runbook (13), build vs. buy (6), AI services (6).
- **Placeholder content:** board members, partners, governance documents, the contact person; all projects, numbers and stories are demo data.
- **Wording:** the Pijin strings need a native speaker; the privacy policy needs a legal read.
- **`project-instructions/decisions.md`** still describes automatic owner assignment, a limit of 5 form sends per hour (the code allows 10) and a language cookie (there is none).

## Database changes

Two migrations. No tables or columns change.

| Migration | Change | Why |
| --- | --- | --- |
| `20261207000100_v07_contact_person` | Four rows in `cms.page_block` for the Contact page: `person_name`, `person_role`, `person_email`, `person_phone` | The named contact person |
| `20261207000200_v07_view_grant` | `GRANT SELECT` on all views in `report` to `srandc_app` and `srandc_readonly` | One view lost its grants in v0.4 |

Also: `db/srandc_database.sql` no longer inserts the starter admin (this affects new databases only). The ERD does not change.

## What I need from you

1. Deactivate `admin@example.org` on the shared database and on AWS, or confirm its password was changed.
2. Run `project-instructions/v0.7/srandc_database_v0.6_to_v0.7.sql` on AWS.
3. Enter the real contact person in Site Management.
4. Read `BRAND.md` and confirm or change the sizes and the cultural fit text.
5. Hand in `srandc_database_v0.7_full.sql` for IS 402 in place of the older script, and decide whether the three older hand-in files that still print the starter password should be corrected.
6. Check which database role the AWS app signs in with (see "A fault found on the way").
