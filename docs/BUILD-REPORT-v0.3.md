# Build report: v0.3

December 1, 2026. Written by Claude for the SR&C INTEX team, at the end of the v0.3 build.

All eight phases in `project-instructions/v0.3/v0.3-instructions.md` are built, and every test passes. One thing needs your attention before anything else:

**The horizontal logo artwork misspells the name.** The `logo-full-color`, `logo-full-white` and `logo-full-black` files read "Rise & Care Assocation" (the second "i" of Association is missing). I did not put them on the site. The stacked logos and the icons are spelled correctly and are in use. See "Decisions to review" for what the site shows instead.

The work is on the git branch `v0.3` (one commit per phase, nothing pushed, nothing merged). The earlier reports, `docs/BUILD-REPORT.md` and `docs/BUILD-REPORT-v0.2.md`, are unchanged.

## Phases

| Phase | Status | Notes |
| --- | --- | --- |
| 0. Fresh clone | Done | `npm run check:clone` passes |
| 1. Real logo | Done, with one change | Horizontal logo not used (misspelled); accents not used |
| 2. HTML emails | Done | Real sending through Amazon SES is untested |
| 3. Forgot your password | Done | |
| 4. Sign-in routing and roles | Done | |
| 5. Public site | Done | |
| 6. Admin portal | Done | |
| 7. Field app | Done | |
| Wrap up | Done | Guides in `docs/` updated; this report |

## How to run it

1. `git checkout v0.3`, then `npm install`.
2. Nothing to migrate: both new migrations are already applied to the shared database. The database was **not** reseeded.
3. `npm run dev`.

Photos are unchanged from v0.2 (`npm run photos:import` once per computer). The README now walks a teammate from clone to running app, with an "If it doesn't start" table.

OneDrive will ask about deleted files (the placeholder logos and a few removed views). Choose **Delete**.

## Test results

| Test | Command | Result |
| --- | --- | --- |
| Fresh clone | `npm run check:clone` | Passes: clone, `npm ci`, app loads, every `require` resolves |
| Field app sync | `npm run test:field-sync` | 22 of 22 |
| Edit request conflict | `npm run test:conflict` | 14 of 14 |
| Client handoff | `npm run test:handoff` | 6 of 6 (publish 3 clicks, approve 3 clicks, export 2 clicks) |
| Forgot your password (new) | `npm run test:reset` | 18 of 18 |
| Roles and sign-in routing (new) | `npm run test:roles` | 13 of 13 |

The role check failed two checks on one run and passed on the next with no change; the log showed a dropped database connection. If a test fails once, run it again before worrying.

Beyond the test scripts, each area was exercised in Chrome by one-off scripts: every pop-up form (opens, shows a validation error inside itself, saves, works as a plain page with JavaScript off), the inquiry pop-up and success message, the map's scroll behavior, Stories paging, the Projects / Businesses tabs, the Info dropdown, and screens at 1440 and 390 px for sideways scrolling.

### Page weight (first load, phone width, empty cache, compressed)

| Page | Transferred |
| --- | --- |
| Field app `/app/` | 50 KB |
| `/` | 53 KB |
| `/about` | 56 KB |
| `/get-involved` | 28 KB |
| `/contact` | 28 KB |
| `/impact` | 122 KB |
| `/stories` | 113 KB |
| `/projects` | 104 KB |
| `/documents` | 31 KB |
| `/university-projects` | 33 KB |
| `/pillars/education` | 54 KB |
| `/pillars/basic-human-needs` | 82 KB |
| A story page | 111 KB |
| A business page | 62 KB |

All far under 1 MB. The logo files add about 2 to 5 KB per page.

Not run: Lighthouse, a real phone (including the map's two-finger gesture), a screen reader, real email programs (the emails were only viewed in Chrome), Amazon SES and anything else on AWS. The AI accuracy script was not rerun.

## What was built

### Phase 0: fresh clone

- Ignore rules for top-level folders now start with `/`, so they cannot hide a folder deeper in the project again. Nothing the app needs is ignored.
- `npm run check:clone` clones the current branch into a temporary folder outside the project, runs `npm ci`, loads the app with a dummy environment and resolves every `require` in `src/` and `scripts/`, including the ones only used in SES or S3 mode.
- Every package the code requires is in `package.json`.
- `npm run photos:import` explains what to do when the photo folder is missing, and exits without an error.
- README: new setup steps and an "If it doesn't start" table.

### Phase 1: logo

- `npm run brand:build` makes small copies of the artwork in `public/brand/` (1x and 2x), the favicon (`.ico` with 16, 32, 48, plus a 32 px PNG), the app icons (192, 512, a maskable 512 on brand teal) and the Apple touch icon. The largest logo file a page loads is under 25 KB. The output is committed, so nobody needs to run it unless the artwork changes.
- `views/partials/logo.ejs` takes a variant: `white`, `color`, `icon` or `stacked`.
- Every placeholder is replaced: public pages, error pages, sign-in pages, admin sidebar, Site Management preview, field app header, field app sign-in and install pop-up, emails.
- Colors: `color-scheme.md` and `public/css/tokens.css` match. No change needed.

### Phase 2: HTML emails

- Every email is now a branded HTML email with a plain-text version, from one layout (`views/emails/layout.ejs`) and one template pair per email. Eleven emails: sign-in code, invite, account ready, password reset, password changed, inquiry auto-reply, new inquiry assigned, staff reply, Donor Newsletter, university application received, university team approved.
- In development the text still prints in the terminal, and the HTML is also written to `storage/dev-emails/` so you can open it in a browser.
- New settings: `EMAIL_FROM_NAME`, `EMAIL_REPLY_TO`. `EMAIL_FROM` is now just the address; the old `Name <address>` form still works.
- The Donor Newsletter has an unsubscribe link in its footer and the one-click unsubscribe headers that mail providers look for.
- New admin-only page, **Email templates**: every email shown with sample data, in HTML and text, with a "Send test email to me" button.
- `docs/runbook.md` has the SES checklist.

### Phase 3: forgot your password

- "Forgot your password?" on the sign-in page and on the field app's first screen. The answer is always the same message, whether or not the address has an account.
- The link lasts 60 minutes and works once; a new request cancels earlier links. Only a hash of the link's token is stored.
- After a reset: every session of that person ends, trusted devices are forgotten, a lockout is cleared, and a "your password was changed" email is sent. They still need the emailed code to sign in.
- Limits: 5 requests an hour per network address, 3 an hour per email address. Requests, completed resets and bad links are in the audit log; the token never is.

### Phase 4: sign-in routing and roles

- **The bug:** any sign-in link that carried `next=/app` sent the person to the field app, even an admin. The field app's own sign-in link carries it, so an admin who used that link once kept landing there.
- **Now:** Admin, Editor and Viewer always land on `/admin`. Only people who hold the Field staff role can open the field app or use its API. Someone with both kinds of role lands on `/admin`, and on the field app when they open its sign-in link themselves.
- People with both get a **Field app** item in the admin sidebar and an **Admin site** button on the field app home screen.
- The admin demo account now also holds Field staff.

### Phase 5: public site

- Top bar, footer links, Home (new section order, stacked Mission / Vision / Values, partners strip that eases to a stop), About button labels, Get Involved (six cards, all teal, success message with "What happens next" after an inquiry).
- Impact & Results: smaller map inside the page margins, never over the top bar; the wheel scrolls the page until the map is clicked; pin pop-ups have no link; the projects section and the extra lines are gone.
- Stories: process text removed; stories load 12 at a time as you scroll, with a "Load more" link when JavaScript is off.
- Projects & Businesses: sticky tabs; map-pin button on each card that opens the map with that pin selected; business name links to the profile; chart removed.
- Spacing fixes on Documents, University Projects and Privacy Policy. Every section of every public page now has the load-in animation.

### Phase 6: admin portal

- One pop-up pattern for short forms (`public/js/admin-modal.js`): X button, Escape, click outside, a question before closing with unsaved changes, errors shown inside the pop-up, rounded corners with the scrollbar inside. Every form is still an ordinary page when JavaScript is off.
- In pop-ups now: contact add and edit, add note, change status, change owner, reply, university problem add and edit, invite user, project and business add and edit, Manage Data records.
- Contact and Inquiry pages reworked as listed in the instructions.
- Field Entries: the Pending tab, its count, the sidebar badge and the dashboard card all use one shared count.
- Story page shows the photos once with one "Consent given" indicator. Photos & Consent is a top-level item; a photo card opens the list of people, and withdraw consent lives there.
- Donor Newsletter: "Drafting…" state on the AI buttons; dates are no longer flagged as typed numbers.
- Invite and user forms: searchable project picker with removable chips.
- Every notification can be dismissed.

### Phase 7: field app

- Project rows have no arrow and open the project page. Admin site button for people with both roles, hidden without signal. New labels in English and Pijin. The app's cache version changes by itself when its files change.

## Decisions to review

- **Logo.** In place of the misspelled horizontal logo, the top bar, footer, error pages and admin sidebar show the white icon with the name as real text beside it. Sign-in pages and emails use the stacked color logo. When a corrected horizontal file arrives, see the note at the top of `scripts/build-brand.js`.
- **Accents not used.** The wave, sun and leaf pictures were optional and are not on the site.
- **Fonts unchanged.** `color-scheme.md` names Young Serif and Work Sans; the site still uses Georgia and the device's system font, by the earlier "no font downloads" decision. Say so if you want the named fonts.
- **Field Entries "bug" was a labeling problem.** The Pending list was already correct: it showed one approved entry because that entry has a change request nobody has decided yet. Its row carried both "Change request" and "Approved" badges, which read as an approved request. The row now says "Change request waiting" and "On an entry that is already approved". The real fault was the sidebar badge, which ignored change requests and showed one fewer.
- **"Additional context" on the inquiry page.** There is no section by that name, so "Additional contacts" was moved under Contact. Confirm that is what was meant.
- **"Duplicate Owner / Status area".** Read as the status pill in the page header plus the inline owner form. The stepper in the Status card is now the only status display on that page.
- **Closing a contact** is now a choice in the Change status pop-up, not a separate button.
- **Links inside paragraphs keep a thin underline** on the public site, because the link color alone does not contrast enough with body text to meet WCAG. Email, phone and footer links follow the instruction (underline on hover and focus only).
- **Home page keeps its closing call-to-action band** after Current Partners.
- **Admin site button in the field app** asks the person to sign in again, because a 30-day field session is never accepted as an admin session.
- **Editing an existing user stays a full page** (it also carries the password and deactivate actions). Inviting is a pop-up.
- **Impact page without JavaScript** links to Projects & Businesses in place of the removed list.
- **Reset links share the invite table** (`core.user_invite` with a new `purpose` column), so there is no `core.password_reset` table.
- **No reseed.** The demo admin's Field staff role was added by the migration (only where that demo account exists) and in the seed.
- **Visual editor on more pages.** Its files (about 265 KB) now also load on University Board, Projects & Businesses and Manage Data lists that have a long-text field, because their forms open in pop-ups there.

## Database changes (update the ERD)

Migration `20261203000100_v03_email_types.js`:

- `crm.email_message.email_type`: two more allowed values, `password_reset` and `password_changed`.

Migration `20261203000200_v03_password_reset_and_roles.js`:

- `core.user_invite`: new column `purpose` (`invite` or `reset`, default `invite`).
- `core.sign_in`: `end_reason` also allows `password_reset`; `outcome` also allows `password_reset` (a marker row written when a password is reset).
- Demo data: `core.user_role` row giving `admin.demo@example.org` the Field staff role.

No tables were added. A test account, `reset.test@example.org`, exists in the shared database and is deactivated; `npm run test:reset` uses it.

## TODOs in the code

| Where | What |
| --- | --- |
| `views/admin/crm/inquiry.ejs` | Confirm "Additional context" meant the Additional contacts card |
| `src/services/donor-updates.js` | A bare number from 1900 to 2099 is read as a year, so "2026 families" is not flagged; "May 12 families" reads as a date |
| `src/db/seed.js` | Carried over: invented board members and partners, tax status, contact person |
| `src/view-helpers.js` | Carried over: admin times shown in US Mountain time |

## Known gaps

- **Amazon SES is untested.** The HTML body, From name, Reply-To and unsubscribe headers are written against the SDK's types only.
- **Emails were viewed only in Chrome.** Gmail, Outlook and phone mail apps may draw them differently.
- **Development email copies hold sign-in codes and reset links.** They are in `storage/dev-emails/` (not in Git) and are only written in development mode.
- **Hero Donate button and tests.** Its gentle animation never settles, so a browser test cannot click it; tests use the top-bar Donate.
- **Unused leftovers.** A few style rules, `views/public/partials/sparkline.ejs` and one query are no longer used and were left in place.
- **Pijin is still a draft**, including the new labels ("Admin saet", "Iu fogetem paswod blong iu?" and the no-Field-staff message).
- **Everything listed as untested in the v0.2 report still is.**

## What I need from you

- **A corrected horizontal logo** ("Association"), or confirmation that the icon with text is fine. The README in the logo folder also says vector (SVG) files are a separate handoff item.
- **SES details** (verified domain, region, from address), then a real test send from the Email templates page.
- **Answers to the decisions above**, mainly "Additional context", the fonts and paragraph link underlines.
- Still open from v0.2: tax status, real board members and partners, a named contact person, photo clearance, a Pijin speaker, rotating the secrets pasted into the chat.
