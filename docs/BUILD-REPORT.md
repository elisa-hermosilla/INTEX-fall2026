# Build report: first full draft

December 1, 2026. Written by Claude at the end of the overnight build, for the SRCA INTEX team.

All 13 phases in the kickoff prompt were built and each was run in a real browser before it was committed. The three acceptance tests in the decisions file pass. This is still a first draft: the list of gaps and assumptions below is the part to read before you rely on any of it.

The work is on the git branch `first-draft` (one commit per phase, nothing pushed, nothing merged into `main`).

## Phases

| Phase | Status | Notes |
| --- | --- | --- |
| 1. Database changes | Done | Migration `20261201000100`. A second migration, `20261201000200`, adds the small columns and tables listed under "Database additions" |
| 2. Foundation | Done | |
| 3. Sign-in, MFA and roles | Done | No self-service "forgot password"; an admin sends a new set-password link |
| 4. Demo data | Done | `npm run db:seed`, rerunnable |
| 5. Field app | Done | Acceptance test passes. Pijin text is a draft |
| 6. Field review in admin | Done | |
| 7. Public site | Done | |
| 8. Lite CRM | Done | |
| 9. Site management | Done | The preview is a simple panel, not a copy of the public page |
| 10. Manage data and audit log | Done | |
| 11. AI features | Done | Running on the real Claude API with the key Jared supplied |
| 12. University project board | Done | |
| 13. Handoff documents | Drafted | Ten documents in `docs/`, each with `[TBD]` items for the team |

## How to run it

1. `npm install`
2. Copy `.env.example` to `.env` and fill in `DATABASE_URL` (Jared's machine already has a working `.env`).
3. `npm run migrate`
4. `npm run dev`, then open http://localhost:3000

The Supabase development database already has both migrations applied and the demo data loaded.

### Test accounts

The password for every demo account is `SrcaDemo-2026`.

| Role | Email | Where |
| --- | --- | --- |
| Admin | admin.demo@example.org | http://localhost:3000/admin |
| Editor | editor.demo@example.org | http://localhost:3000/admin |
| Viewer | viewer.demo@example.org | http://localhost:3000/admin |
| Field staff (English) | field.demo@example.org | http://localhost:3000/app/ |
| Field staff (Pijin) | field2.demo@example.org | http://localhost:3000/app/ |

The 6-digit sign-in code is printed in the terminal that is running the app, because email is in development mode.

### A demo path

1. **Public site:** open `/`, then Info (map, charts, stories, businesses), then Get involved and send the donor form.
2. **Admin, as the editor:** the dashboard shows the new inquiry. Open it in Inquiries, look at the AI triage suggestion, press "Draft with AI", edit and send the reply.
3. **Field app, as field.demo:** open `/app/` on a phone-sized window, turn on airplane mode (or Chrome DevTools > Network > Offline), record an entry with a photo, turn the network back on and watch it upload.
4. **Admin again:** Field entries shows the new entry. Approve it, then reload the public home page: "People served" has gone up.
5. **Site management:** change the home headline, Save draft (public page unchanged), Publish (public page changes), then Restore the earlier version.

## Acceptance tests

Each test drives the real app in Chrome.

| Test | Command | Result |
| --- | --- | --- |
| Field app sync: 10 entries with photos recorded in airplane mode, reconnect, all in admin, nothing lost or duplicated | `npm run test:field-sync` | 22 of 22 checks pass |
| Edit request conflict: change requested offline, entry edited in admin, request arrives as Conflict, reviewer picks per field, no value lost | `node tests/edit-conflict.test.js` | 14 of 14 checks pass |
| Client handoff: publish a page update, approve a field entry, export the CRM, each within three clicks of the dashboard | `node tests/handoff.test.js` | 6 of 6 checks pass; each task took 2 clicks |

Two things the automated field test cannot prove, which someone should check on a real low-cost Android phone using the manual script in `docs/field-app-guide.md`:

- **Background Sync with the app closed.** The code registers it, but the test only covers upload while the app is open.
- **Install to the home screen**, the camera, and real GPS.

### Page weight (first load, empty cache, compressed)

| Page | Transferred |
| --- | --- |
| Field app `/app/` | 43 KB for the page. The service worker then downloads the same files once more to store them, which this figure does not include |
| `/` | 18 KB |
| `/about` | 19 KB |
| `/get-involved` | 19 KB |
| `/pillars/education` | 23 KB |
| `/info` | 111 KB, of which about 39 KB is map tiles |

All are far under the 1 MB budget. The demo photos are small synthetic images; real photos will add weight, though images are resized to three widths and lazy-loaded.

Lighthouse was not run. The build principles ask for 95+ on the deployed HTTPS site, which does not exist yet.

### AI triage accuracy

`npm run ai:accuracy` ran the real model (`claude-haiku-5-5`) on the 32 seeded inquiries that have an expected answer. Full results are in `docs/ai-accuracy-results.md`.

| Field | Correct |
| --- | --- |
| Inquiry type | 32 of 32 |
| Pillar | 28 of 32 |
| Spam flag | 31 of 32 |
| Likely value | 18 of 32 |

Two cautions. The "expected" answers were written by me, not by SRCA staff, so "likely value" in particular measures agreement with my own judgment. And an earlier run of the same script scored pillar 30 of 32 and likely value 19 of 32, so expect a point or two of run-to-run variation. The brief asks for 30 or more inquiries, which this meets; the team should review the expected labels before presenting the numbers.

## Decisions I made that you should review

These go beyond, or bend, what the instructions said.

- **AI spam flag acts immediately.** When triage marks an inquiry as spam, the inquiry is flagged at once, so no auto-reply or owner email goes out. Staff can clear the flag and that counts as an override. This is the one place an AI output takes effect before a person looks at it. If the team wants strict "human approves everything", change `runTriage` in `src/services/inquiries.js`.
- **Auto-reply waits for triage.** The submitter's confirmation page is instant, but the auto-reply email is sent after triage finishes (a few seconds), so spam does not get a reply.
- **Sending a reply moves a New contact to Contacted** automatically.
- **Entry "Conflict" status.** A pending entry with a conflicting change request shows as Conflict and cannot be approved until the conflict is resolved. An approved entry stays approved.
- **Uploads retry by themselves.** If the server cannot take an upload, the field app tries again after 15 seconds, then waits longer each time up to 5 minutes.
- **A phone's queue only uploads for the person who recorded it.** If a different worker signs in on the same phone, the server refuses the queued items until the first worker signs in again.
- **Privacy erase is wider than specified.** It also overwrites staff notes, unsent drafts and stored email text for that contact, since those can hold personal details.
- **Donor update placeholders become bare numbers** (the writer adds the unit in words). Typed numbers do not block approval, but the approver must tick "I checked the typed numbers". An unknown placeholder does block.
- **University board:** every write needs the publish permission; an application gets a short receipt email; declining sends no email; an empty milestone can be removed.
- **Manage data edits go live immediately** (no draft). Drafting is for site content only.
- **Password hashing uses `bcryptjs`** (the bcrypt algorithm in pure JavaScript) so the app host needs no native build.
- **CSRF protection covers the admin site and sign-out.** Public forms rely on the honeypot and rate limit, and the field app API on a custom header.
- **Fonts:** Georgia headings and the system font, per the font hand-off. The field app uses the system font throughout.
- **Demo copy.** The seed fills in mission, vision, values and history text so the site reads properly. It is placeholder wording and is marked `TODO(team)` in `src/db/seed.js`.
- **Sidebar additions.** Donor updates, Manage data and AI accuracy were added to the admin sidebar; the mock-up did not show them.

## Database additions (update the ERD)

Migration `20261201000200_build_support.js` adds what the decided features needed but the schema lacked:

- `public.session` (sessions in Postgres)
- `core.sign_in.outcome`, and `session_sid` made optional, so failed attempts can be logged
- `core.staff_user.must_change_password`
- `core.user_invite` (72-hour invite links)
- `core.exchange_rate` (saved SBD to USD rate)
- `core.project.slug` and `core.project.photo_id`
- `cms.board_member.bio`
- `crm.contact.erased_at`
- `field.field_entry.expected_photos` ("2 of 3 photos received")
- `uni.application.report_token_hash` (private progress-report link)
- more allowed values for `crm.email_message.email_type`

## Known gaps

- **Pijin translation is a draft** written without a native speaker (`public/app/strings/pis.js`). It must be reviewed before field staff rely on it. The shared sign-in page is English only.
- **No self-service password reset.** An admin sends a set-password link from the user's page.
- **Amazon SES and S3 are written but never run.** `EMAIL_MODE=ses` and `STORAGE_MODE=s3` have code paths that have not been exercised, because there are no AWS credentials here. Test both on AWS before the demo.
- **HTTPS redirect, secure cookies and HSTS** only switch on with `NODE_ENV=production` and have not been tested behind a load balancer.
- **Rate limits are counted in memory per server**, so with two instances the limit is roughly doubled.
- **Sign-in location** ("Chrome, Utah" in the mock-up) shows the browser only; there is no IP-to-place lookup.
- **Times in admin are shown in US Mountain time**, hard-coded (`TODO` in `src/view-helpers.js`).
- **Triage cannot be filled in by hand** when the AI is unavailable; only Retry is offered.
- **Admins see a Delete link on System notes.**
- **Orphan files.** A photo or PDF uploaded on a form that then fails validation, or in a draft later discarded, stays in storage.
- **Unsubscribe is a plain link** (one click, as decided), so an email scanner that opens links could unsubscribe someone.
- **Withdraw consent from the Stories page** was built but not exercised by a test, to keep the demo consent records intact. The same action on the field review screen uses the same code.
- **The map loads straight away on Info** because it sits near the top of the page; it is still small.
- **No Lighthouse run, no deployed URL, no backup or restore test.** These need the AWS environment.
- **Logo and brand are placeholders** (`public/brand/`).
- **Handoff documents are drafts.** `docs/admin-guide.md` describes several screens from the decisions file rather than from the finished screens, so its click paths need a pass. `docs/ai-services.md` and `docs/running-costs.md` contain estimates I made, labelled as unconfirmed.

## What I need from you

- **Rotate the secrets that were pasted into the chat** once INTEX is over: the Supabase database password, the Supabase secret key, and both Claude API keys (the first one, set up for Sonnet, was never used and can be deleted now).
- **Amazon SES details** (region, verified domain, from address) when the team has them. Then set `EMAIL_MODE=ses`, `EMAIL_FROM` and `AWS_REGION`.
- **A decision on the AI spam flag** (see above).
- **A Pijin speaker** to review the app text.
- **SRCA's real wording** for mission, vision, values, history, legal status and the named contact person.
- **The `[TBD]` items** in each handoff document (the docs list them).
- **Tell the team before reseeding.** `npm run db:seed` resets the shared demo data, including anything a teammate has entered.
