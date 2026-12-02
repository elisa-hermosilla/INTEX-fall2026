# Build report: v0.5

December 2, 2026. Written by Claude for the SR&C INTEX team, at the end of the v0.5 build.

Every item in `project-instructions/v0.5/v0.5-instructions.md` is built: the corrected logo set, the answers to the v0.4 report, the Dec 2 team meeting changes and the first user-test changes. All tests pass: 64 regression test files and the six acceptance tests (details below).

Three things to know first:

1. **The shared database has the v0.5 text changes.** As in v0.4, I backed it up first (`project-instructions/v0.5/srandc_database_before_v0.5_migration.sql`, not in Git) and then applied the one new migration with `npm run migrate`, no reseed. It changes stored text only, so v0.4 code keeps working against it. Afterwards 14 public pages and the health check answered 200.
2. **Nothing was tried on a real phone.** The iPhone install steps, the camera button and the Windows scrollbar fix were checked in desktop Chrome only. See "Open risks".
3. **The Pijin text added in this version needs a native speaker's check**: the new field app strings and the short Pijin summary in the privacy policy.

The work is on the git branch `v0.5` (made from `v0.4`; nothing pushed, nothing merged). Earlier reports are unchanged.

## How the work was organized

| Who | Model | Work | Commits |
| --- | --- | --- | --- |
| Main session | Fable | Logo and brand; privacy wording; email log cleanup; Use of Funds; rubric heading; placeholders; review and merge of each area; security review of Assign All and the map pin route; tests; this report | `092f1f3`, `ff4a205`, `cfa450b`, `1efb5cf`, `880e809`, `7b168a8`, `3c0c9c9` |
| Agent 1 | Sonnet | Public site | merge `17fd3b4` |
| Agent 2 | Sonnet | Admin site | merge `fdeae2d` |
| Agent 3 | Sonnet | Field app | merge `aa46025` |
| Agent 4 | Haiku | Read-only wording and language-key sweep after the merges | no commits; I applied its findings |

**What I changed from the agent guidance, and why.** Nothing in substance: four agents, Sonnet for the three build areas, Haiku for the mechanical sweep, Fable only for this session. Two small choices: the Haiku sweep was read-only (it reported and I fixed, so a cheap model never edited code unreviewed), and I did the logo myself before the agents started, because all three areas show it.

## How to run it

Unchanged from v0.4. `npm run migrate` applies the one new migration. `npm run brand:build` now reads the corrected logo folder.

## Test results

`npm run test:regressions`, on a throwaway local database: the full run on the merged code gave **1,634 checks passed, 1 failed, in 64 test files**. The one failure was a check that still expected the old privacy sentence; I updated it and that file now passes 56 of 56. After the last wording fixes I reran the three files they touch (`pub-06-public-site` 56 of 56, `site-00-screens-load` 106 of 106, `v05-field-app-ui` 11 of 11), not the whole suite again.

| Acceptance test | Result |
| --- | --- |
| `npm run test:conflict` | 14 of 14 |
| `npm run test:field-sync` | 22 of 22 |
| `npm run test:reset` | 18 of 18 |
| `npm run test:roles` | 13 of 13 |
| `npm run test:switch` | 13 of 13 |
| `npm run test:handoff` (publish and CSV in 3 clicks) | 6 of 6 |

- **Page weight:** public pages are 36 to 133 KB on first load and the field app is 71 KB. The limit is 1 MB.
- **Fresh clone** (`npm run check:clone`): passed.
- **Migration:** run down and up on a local copy of v0.4 data; every row came out as expected both ways.

New regression tests in this version: `v05-assign` (permission check, skip when assigned meanwhile, one email per owner, audit entries, AI tracking, double submit), `v05-admin-pages` (Site Management cards, newsletter filter, number colors and their contrast), `v05-pin-details` (the map pin route sends only public data), `v05-field-app-ui`, `v05-sync-no-background`, `v05-cleanup-email-log`.

The `a11y-02-reveal` test failed by chance in v0.4 full runs. The cause was in the test (it measured the page height once, before photos loaded) and is fixed.

## What was built

### Logo and brand

- `scripts/build-brand.js` reads only `project-instructions/Logos/Logos redone/SRC-complete-brand-assets/`. If a needed file is missing it stops; it never falls back to the old misspelled files. All files were present.
- The horizontal color logo (`full-rounded-color`) sits on a small white chip in the public top bar, the public footer and the admin sidebar (with a small "Admin" label). This was changed after review; see "After review". The icon-plus-text workaround in `views/partials/logo.ejs` is gone; the picture's alt text is the full name.
- Sign-in pages keep the stacked logo (`compact-rounded-color`). Error pages use the same top bar as the page they replace.
- Emails use `full-rounded-color` from `white-background/`.
- Tab icon: the 32 px transparent rounded icon, plus 16 and 48 px copies in `favicon.ico`.
- Field app manifest: 192 and 512 rounded (`any`), 512 square (`maskable`). Apple touch icon: square, 180 px.
- Site Management preview shows the same logo chip on the same teal band as the live top bar.
- The field app's service worker cache version is a hash of its files, so it changed by itself when the icons changed.
- Checked in the browser at 390 and 1440 px: top bar, footer, admin sidebar (open and as the phone menu bar), sign-in, the 404 page. The logo is readable on each teal band.

### Answers to the v0.4 build report

- **Decisions to review:** all ten left as built.
- **Privacy policy:** sign-in records and system emails are kept 2 years; the audit log is kept permanently and an erased contact's name, email and phone are removed from it; failed sign-ins record the typed email, never the password. Changed in `docs/privacy-policy.md`, which the public `/privacy` page shows. A migration makes the same change to a copy saved in Site Management, if one exists.
- **Email log cleanup:** `npm run cleanup` removes `crm.email_message` rows older than 2 years. An AI reply draft that pointed at a removed email keeps its text. Tested; runbook updated.
- **Session ended on a phone:** behavior kept. `docs/field-app-guide.md` and `docs/technical-guide.md` describe it.
- **Left as they are:** reject notes, "Record consent again", the newsletter year `TODO`.
- **Placeholders:** see "Decisions to review" below.

### Public site

- **Home header:** fills the window height minus the top bar (minimum 30rem, maximum 62rem). Measured at 1366x768, 1440x900, 1920x1080 and 1280x600: "What guides us" starts exactly below. Text left; a large photo on the right, a rectangle with rounded corners (the diagonal split was dropped after review); stacked with text first on phones. The buttons sit lower, with clear space.
- **Donate breathing:** three times on load, three more each time it scrolls back into view or the pointer rests on it; a 3% size change and a faint shadow; none with reduced motion.
- **Fade-in:** text and buttons first, then the photo, which fades in when its file has arrived and whose space is reserved. Sections below fade in as you scroll to them, with one timing. Nothing is hidden without JavaScript.
- **Other pages:** pause icon button on Current partners (named, `aria-pressed`, tooltip); larger "There's a place for you" text and button; centered board cards; "Read Bio" chip opening a modal; shorter map help text; "Key results" button removed; "View Project List"; story footer note removed.
- **Continue Reading:** on the home success story (now a button), story cards, the story page's "More stories" and pillar pages.
- **Vision and Values:** one block, vision first and then the value cards; Mission separate. Only the template changed; the Site Management fields are the same.
- **Pillar cards:** the whole card is one link (the title, stretched over the card).
- **Map pin modal:** a pin opens a modal with photos, kind, name, place, pillar, description, numbers and the latest story. It loads from a small route, `GET /impact/pin/:id`, when it opens. Enter or Space on a focused pin opens it; focus returns to the pin on close. A business has an "Open full profile" link.

### Admin site

- **Assign:** unassigned rows have Assign and Open. Assign opens a modal with the inquiry preview and an owner select preselected with the AI's suggestion. It saves through the existing Change Owner route, so the email, audit entry and AI accuracy record are the same.
- **Assign All:** on the Unassigned tab; "Set all to" plus a select per row; one request, one transaction, one-time form token, row locks, skipped names in the message, one audit entry per assignment, one email per owner after the save. 3 clicks.
- **Site Management:** one card per site page; one open at a time; Home open by default, so publishing is still 3 clicks.
- **Donor Newsletter:** title search and status filter in the URL; the list is now paged at 25.
- **Numbers:** Open, Waiting for Review, People Served and Overdue are tinted chips in the status pill colors; every pair has a contrast of at least 6.7:1; labels unchanged.

### Field app

- Photos are asked for before People; consent rules unchanged.
- "Take Photo" (camera) and "Choose Photos" (several from the camera roll) feed one list with the same limits.
- Browser message names Chrome, Samsung Internet, or Safari on an iPhone. Install steps for Android and iPhone. An iPhone is told to add the app to the Home Screen and why.
- Sync with no Background Sync support: it syncs on open and when the phone comes back online (confirmed in code and by a new test).
- "Return to Admin Site": a teal button right of the greeting, only for people who can use the admin site.

### Modal scrollbars

Each front end now scrolls an inner area inside the rounded box (public and field app) or keeps a short, rounded scrollbar clear of the corners (admin).

## After review

Jared looked at the first v0.5 build and asked for three changes. All three are done (commit `REVIEW_COMMIT`).

1. **Home header photo.** The diagonal, full-bleed photo is gone. The photo is a rectangle with rounded corners again, and larger: about 680 by 510 px on a 1366 px laptop, wider than the text column. The text still lines up under the logo, and the header still fills one laptop screen.
2. **Fade-ins on Home and About.** Everything used to fade in at once when the page loaded. The cause was the v0.4 safety net for A11Y-02: 1.5 seconds after load it showed the whole page, so nothing was left to fade in on scroll. The safety net now shows only what the reader has reached (anything whose top is above the bottom of the window), on a timer and on every scroll. A page still cannot stay blank, and sections below now fade in when you scroll to them. This applies to every public page, not only Home and About.
3. **Header photo fade.** The photo used to pop in when its file finished loading. It now fades in at that moment.
4. **Logo on teal.** The top bar, footer and admin sidebar showed the black-and-white version. They now show the unchanged color logo on a small white rounded chip (Jared's choice; the color logo's dark lettering cannot be read on teal). The unused white logo files were removed from `public/brand/`.

New test: `tests/regressions/v05-home-header-fades.test.js` (24 checks: the header on two laptop sizes and a phone, fade on scroll on Home and About, the safety net with the observer switched off, the photo fade, and nothing hidden with JavaScript off or reduced motion). `a11y-02-reveal` was updated for the new safety net.

Tests after these changes: the full regression suite gave **1,659 checks passed, 0 failed, in 65 test files**. `handoff` passed 6 of 6 and `switch-apps` 13 of 13. Home is 41 KB and About 43 KB on first load. These figures replace the ones under "Test results" for the regression suite.

## Decisions to review

1. **Placeholders.** Until the team supplies real details, the public site shows marked placeholders, not invented facts:
   - Two invented board members became "Board member (placeholder)" and "Board member (placeholder 2)".
   - Devin Lindley keeps his name with the title "Board member" and the bio "Placeholder: biography to be added."
   - Three invented partners on Home became "Partner (placeholder 1)" to "(placeholder 3)". The invented organizations stay in the CRM demo data, where demo contacts belong to them, but are off the public strip.
   - US tax status and a named contact person were never shown, so nothing changed there.
2. **Pijin in the privacy policy.** The policy is English only. I added one short Pijin paragraph under the retention section instead of translating the whole policy.
3. **Assign All counts per contact.** The owner lives on the contact, so one contact with two unassigned inquiries is one row ("+ 1 more"). The message and the email count every inquiry.
4. **Assign refuses a takeover.** If someone else assigned the contact while the modal was open, Assign changes nothing and says so.
5. **Inquiries page tiles.** That page has no Open, Waiting or Served tiles, so its four tiles were tinted the same way (new, in conversation, partner, overdue).
6. **"Progress toward self-sustaining" is not in the pin modal.** No such figure exists in the data; the business page already leaves it out on purpose.
7. **Maskable icon.** As instructed, it is the square icon, which fills the whole canvas. A phone that cuts a circle may trim the tip of the hand and one sun ray.
8. **Erase and the Assign All email.** One Assign All email lists several contacts, so erasing a contact now also removes their name from the body of emails filed under someone else.
9. **"Return to Admin Site" shows only while the phone is online**, since the admin site cannot open offline.

## Open points

- **Wording sweep:** every string key exists in English and Pijin, no old label is left, and every image has alt text. Nine buttons were not in Title Case and are fixed. Not changed: the field app's first-run link "Go to the admin site" (a sentence-style link, not the new control).
- **Reject notes** still answer with a message at the top of the page (A11Y-07). Known limit, as agreed.
- **The cleanup schedule** in production is still to be decided (`docs/runbook.md`).
- **The home header photo:** the demo data has no home photo, so the live demo shows the placeholder tile until one is chosen in Site Management. The tests put a photo there and check its size and fade.

## Known limits

- Password hashing stays on `bcryptjs`; the Audit Log page scans the whole table (both agreed in v0.4).
- Reject notes (above).

## Open risks: not tested

- **Real phones:** iPhone Safari (install steps, Home Screen behavior, storage being cleared), the camera opening from "Take Photo", Samsung Internet.
- **Chrome on Windows with classic scrollbars:** the modal corner fix was built to the cause but headless Chrome draws overlay scrollbars, so nobody has seen it on a real window. Worth a 30-second look at each of: public inquiry pop-up, bio modal, pin modal, an admin modal, the field app install sheet.
- **Dark-mode mail programs:** the email logo now has its own white panel; not seen in a real mail program.
- Everything listed in the v0.4 report (AWS, the real AI model, screen readers) still stands.

## Database changes

One migration, `20261205000100_v05_text`. It changes stored text only; no tables or columns.

| Change | Rule |
| --- | --- |
| `cms.document_type` label "Where the money goes" becomes "Use of Funds" (code `where_money_goes` unchanged) | only if the label is still the old one |
| Document "Where the money goes 2025" becomes "Use of Funds 2025" | only if the title is still the old one |
| Documents intro: "where the money goes" becomes "how funds are used" | only if the text is still exactly the original |
| Privacy text saved in Site Management: the old retention sentence is replaced | only where that sentence appears |
| Placeholder board members and partners (see decisions) | only rows still holding the invented text |

`db/srandc_database.sql`, `src/db/seed.js` and the older migration that holds the Documents intro were changed to match. The ERD does not change.

## What I need from you

1. A look at the "Decisions to review", mainly the placeholders.
2. A native speaker's check of the new Pijin text.
3. A real-phone test of the field app (iPhone and Android), and a look at the modals in Chrome on Windows.
4. A home header photo chosen in Site Management.
5. Real board, partner, contact-person and tax details when the team has them.
6. OneDrive will ask about deleted files (the temporary worktrees). Choose **Delete**.
