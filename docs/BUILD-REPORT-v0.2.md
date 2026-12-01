# Build report: v0.2

December 1, 2026. Written by Claude for the SR&C INTEX team, at the end of the v0.2 build.

All six phases in `project-instructions/v0.2/v0.2-instructions.md` are built, and the three acceptance tests pass. One section was skipped on purpose: the logo, because the logo files are not ready, so the placeholders stay.

The work is on the git branch `v0.2` (made from `first-draft`, one commit per phase, nothing pushed, nothing merged). The first-draft report, `docs/BUILD-REPORT.md`, is unchanged and still describes v0.1.

## Phases

| Phase | Status | Notes |
| --- | --- | --- |
| 1. Local setup and naming | Done | |
| 2. Real content and photos | Done, except the logo | Logo files not ready; placeholders kept |
| 3. Public site | Done | |
| 4. Admin portal | Done | |
| 5. Field app | Done | |
| 6. Wrap up | Done | Guides in `docs/` updated; this report |

## How to run it

1. `npm install` (one new development package, `heic-convert`)
2. `npm run migrate` (already applied to the shared Supabase database)
3. `npm run photos:import`, once per computer. It copies SR&C's photos from `project-instructions/` into the local `storage/` folder. Without it the site works but shows gray boxes where the real photos go.
4. `npm run dev`. The terminal prints `http://localhost:3000` and the computer's network address, which a phone on the same Wi-Fi can open.

The shared demo database was reseeded for this version, as approved. Test accounts and the password (`SrcaDemo-2026`) are the same as in v0.1.

Over the network address, pages load, but phones only allow offline mode, installing the app, the camera and GPS on HTTPS. Test those on the deployed site.

## Test results

| Test | Command | Result |
| --- | --- | --- |
| Field app sync | `npm run test:field-sync` | 22 of 22 checks pass |
| Edit request conflict | `node tests/edit-conflict.test.js` | 14 of 14 checks pass |
| Client handoff | `node tests/handoff.test.js` | 6 of 6 checks pass |

The handoff test changed with the screens. Each task is still within three clicks of the dashboard:

- **Publish a page update:** Site Management, the section, Publish (3 clicks; was 2).
- **Approve a field entry:** Field Entries, the entry, Approve and publish (3 clicks; was 2).
- **Export the CRM:** Inquiries, Export CSV (2 clicks).

Besides these, each area was checked in Chrome at phone and desktop width for sideways scrolling, and the inquiry pop-up, the no-JavaScript inquiry form, the visual editor, the preview and the field app's new screens were exercised by scripts.

### Page weight (first load, phone width, empty cache, compressed)

| Page | Transferred |
| --- | --- |
| Field app `/app/` | 44 KB |
| `/` | 49 KB |
| `/about` | 51 KB |
| `/get-involved` | 24 KB |
| `/contact` | 23 KB |
| `/impact` | 117 KB |
| `/stories` | 105 KB |
| `/projects` | 99 KB |
| `/documents` | 25 KB |
| `/university-projects` | 27 KB |
| `/pillars/education` | 48 KB |
| `/pillars/basic-human-needs` | 76 KB |
| A story page | 105 KB |
| A business page | 57 KB |

All are far under the 1 MB budget, now with real photos. Photos are served at three widths and load only as they scroll into view. The visual editor adds about 265 KB, on admin editing pages only.

Not run: Lighthouse, a real Android phone, and anything on AWS. The AI accuracy script was not rerun; `docs/ai-accuracy-results.md` is still the v0.1 run, and several demo inquiries were reworded since.

## What was built

### Phase 1: local setup and naming

- The app listens on all network interfaces and prints both addresses.
- "SRCA" became "SR&C" in everything a user sees. Passwords, code names and file names kept "srca".
- "Get Involved" is capitalized wherever it is a title or label.
- Every AI prompt asks for American English, and British spellings in text and comments were changed.

### Phase 2: real content and photos

- `npm run photos:import` copies the 41 photos into storage through the normal image pipeline, converting the 11 HEIC files to JPEG. Photos are never committed to Git.
- The seed gives every photo alt text, written by looking at the photo.
- Mission, vision, core values and the tagline come from the company profile. The history and the two founder bios come from the founders bio.
- Legal status and contact details are the real ones.
- Demo projects, businesses, stories and inquiries were rewritten to fit the real program areas and photos. Each project and business has a primary photo.
- Partners: The Church of Jesus Christ of Latter-day Saints and The Lindley Family, plus three invented ones.
- Partner logo upload in admin was tested and already worked.

### Phase 3: public site

- Teal sticky top bar with Home, About, Get Involved, Info (dropdown), Contact and an orange Donate button. The footer shows the contact details on every page.
- Orange buttons only for Donate and the three Get Involved paths; pill links for links to other pages.
- Home, About, Get Involved and Contact changed as listed in the instructions, with scroll-in fades and a side-scrolling partners strip.
- The inquiry form opens in a pop-up with the type preselected. The full-page form at `/get-involved/form` remains for browsers without JavaScript.
- New inquiry type "Ask a question", used by the Contact page and the Get Involved page.
- Info is now five pages: `/impact`, `/stories`, `/projects`, `/documents`, `/university-projects`. `/info` redirects.
- All animation is switched off for people who ask their device for reduced motion, and content is visible without JavaScript.

### Phase 4: admin portal

- One list pattern everywhere: tabs with counts, search, a Filters pop-up, Clear filters.
- New sidebar order; AI Accuracy and the separate roles page removed.
- Inquiries, Field Entries, Stories, Donor Newsletter, Projects & Businesses, University Board, Users & Access, Manage Data and Audit Log changed as listed in the instructions.
- Site Management shows every editable section on one page, with a section editor, an unsaved-changes bar, a full-screen preview and version history per page.
- Long text fields use a Word-style editor (Toast UI Editor) that still saves Markdown.

### Phase 5: field app

- Home, the new project view, orange Record and Save buttons, the gear icon and the install pop-up, in English and Pijin.

## Decisions I made that you should review

- **Spelling in the mission and values.** "Gospel-centred" and "Family-Centred" from the profile are spelled "centered", to follow the American English rule. Everything else is word for word.
- **Home headline.** It is now "Uplifting families in the Solomon Islands.", my wording based on the vision. The tagline sits above it.
- **Consent records for the real photos.** Each photo that shows people has a record for "Adults in …" and one for "Children in …" (with guardian consent), marked "consent on file, provided by SR&C". No real person was given an invented name. Only Corey and Janis Lindley are named.
- **Staff photos have no consent record.** The office team and field officer photos are not attached to a field entry, which is where consent records live. They are not used on any public page yet.
- **Board photos.** Corey and Janis each show one of the two joint "Corey & Janis" photos, because there are no individual portraits.
- **Businesses.** The invented businesses are now a building crew, a concrete block yard and a carpentry workshop, so they match the real photos. "Small Business Classes" is a project under Job creation.
- **Pending demo entries keep placeholder pictures.** The entries that demonstrate missing consent use plain "DEMO PHOTO" pictures, so no real person's photo is shown as lacking consent.
- **Get Involved has more than the instructions list.** Besides the three paths and Ask a Question, it has "Volunteer or mentor" and "Foundations and grant makers" cards and a "What happens next" section. The inquiry form is no longer on the page itself; it opens in the pop-up.
- **Donate on phones.** Only the link row of the top bar stays stuck while scrolling on a phone, so the Donate button scrolls away with the logo row.
- **Export CSV ignores the tab.** It exports every contact that matches the search and filters, so the default tab still exports the whole CRM.
- **Pending count.** The Pending tab can show one more than the sidebar badge, because it also lists approved entries that have a change request waiting.
- **Approving moves on.** After Approve or Reject, the next entry in the list opens.
- **Projects & Businesses editing is admin-only**, as it was under Manage Data. Editors and viewers can look.
- **Invite User pop-ups** preselect Viewer for the admin-site section and Field staff for the field section.
- **Audit Log dates** became a Period filter (24 hours, 7, 30 or 90 days), because the shared Filters pop-up holds drop-downs only.
- **Publish is now three clicks**, not two, because Site Management opens on the list of sections.
- **Visual editor files** come from the Toast UI prebuilt bundle (version 3.2.2), stored in `public/vendor/toastui/`. It is not an npm dependency.
- **Contact photo field removed** from the Contact editor, since there is no named contact person.

## Database changes (update the ERD)

Migration `20261202000100_v02_changes.js`:

- `crm.inquiry_type`: new row `question` ("Ask a question").
- `report.v_triage_accuracy`: dropped. `crm.ai_triage` is unchanged.
- `cms.page`: three new rows (`stories`, `documents`, `university-projects`) and three renamed titles. The slugs `info` and `business-profiles` are kept as identifiers for Impact & Results and Projects & Businesses.
- `cms.page_block`: new blocks `tagline` (home), `contact_phone_1`, `contact_phone_2`, `contact_address` (contact) and an `intro` for each new page.

No tables or columns were added.

## TODOs in the code

| Where | What |
| --- | --- |
| `src/db/seed.js` | Devin Lindley's title and bio are invented |
| `src/db/seed.js` | Two invented board members (Nelson Kaoni, Lydia Fonoti) |
| `src/db/seed.js` | Three invented partners (Pacific Water Alliance, Harbor Rotary Club, South Seas Shipping) |
| `src/db/seed.js` | US tax-deductibility status unknown; the page says nothing about it |
| `src/db/seed.js` | No named contact person; the page shows "SR&C Office" |
| `src/view-helpers.js` | Admin times are shown in US Mountain time (carried over from v0.1) |

## Known gaps

- **Logo and brand are still placeholders** (`public/brand/`).
- **Pijin text is still a draft.** New labels I was least sure of: "Satem" (Close), "Kaen" (Type), "Olketa ripot blong mi fo projek ia" (My entries for this project).
- **Photos on other computers and on AWS.** Photos live in file storage, not Git. Each teammate runs `npm run photos:import`; for AWS, run it once with `STORAGE_MODE=s3` so the files go to the bucket. S3 mode is still untested.
- **Preview twins.** The Site Management preview has its own copy of each public section's layout (`views/admin/site/_preview-section.ejs`). A later change to a public layout needs the same change there. The contact and pillar previews are approximate.
- **Story editor** still uses the v0.1 inline preview and history, not the new full-screen preview.
- **Restore then publish** in Site Management, and the no-JavaScript paths of Site Management, were not exercised by a script.
- **Emails sent and AI calls logs** have no link in the admin site now. Their pages still answer at their old addresses.
- **The Stories page opens on an empty Unapproved tab** in the demo data.
- **After a reviewer edits an entry**, the page returns to the entry without the Previous / Next position.
- **Everything listed as untested in the v0.1 report still is:** Amazon SES and S3, HTTPS behind a load balancer, Background Sync with the app closed, install on a real phone, Lighthouse, backup and restore.

## What I need from you

- **The logo files.** Put the folder in `project-instructions/` and ask for the logo step; it replaces the files in `public/brand/` and the PWA icons.
- **US tax-deductibility status** for the Legal status card.
- **Real board members** (Devin Lindley's title and bio, and the other members), with individual portraits of Corey and Janis if SR&C has them.
- **Real partners**, with logos where there are any.
- **A named contact person**, if SR&C wants one in place of "SR&C Office".
- **A check of the home headline and the "centered" spelling** against what SR&C wants.
- **Confirmation that SR&C cleared the photos for public use.** The consent records in the demo say so on the team's assumption.
- Still open from v0.1: SES details, the AI spam-flag decision, a Pijin speaker, and rotating the secrets pasted into the chat.
