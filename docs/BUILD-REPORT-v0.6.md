# Build report: v0.6

December 2, 2026. Written by Claude for the SR&C INTEX team, at the end of the v0.6 build.

Every item in `project-instructions/v0.6/v0.6-instructions.md` is built: the repeated-email bug, new inquiries starting unassigned, the four-step field app form with saved drafts, and the nine smaller items. All six acceptance tests pass. The regression suite passes except one browser test that fails about one run in five (details below).

Four things to know first:

1. **AWS needs a database update before the v0.6 code goes there.** Run `project-instructions/v0.6/srandc_database_v0.5_to_v0.6.sql` on the AWS database first (it adds two columns and changes no rows). The v0.5 code keeps working after it, so there is no rush between the two steps. I did not touch AWS.
2. **The shared database has the v0.6 migration.** As in v0.5, I backed it up first (`project-instructions/v0.6/srandc_database_before_v0.6_migration.sql`, not in Git) and then ran `npm run migrate`, no reseed.
3. **The field app form was not tried on a real phone.** The four steps, the drafts, the date fixes and the new header icon were checked in desktop Chrome at phone size only. The empty date seen on the Android phone could not be reproduced here; see "Field app".
4. **51 new Pijin strings are drafts** and need a native speaker's check (list under "Field app").

The work is on the git branch `v0.6` (made from `v0.5`; nothing pushed, nothing merged into `main`). Earlier reports are unchanged.

## How the work was organized

| Who | Model | Work | Commits |
| --- | --- | --- | --- |
| Main session | Fable | The repeated-email bug and everything around it; unassigned rule; form errors; eye button; Contact pop-up; thank-you links; email logo; brand files; review and merge of both areas; security review of Manage Staff and draft ownership; the wording sweep; tests; documents; this report | `c4b1db0`, `2ba09e6`, `7595ee6`, `f42708e`, `1c6d307`, `43f6487`, `3fbb7d2`, `9755f23`, `fee8cc9`, `4392a13` |
| Agent A | Sonnet | Field app: four steps, drafts, date, header icon | merge `99180bd` |
| Agent B | Sonnet | Admin: Manage Staff, chip spacing, Invite User | merge `db69289` |

**What I changed from the agent guidance, and why.** Two build agents, as agreed with Jared before the start. I did not start the planned Haiku agent for the wording sweep: after the merges it came down to four searches (old wording, em dashes, string keys in both languages, button capitals), which was cheaper to do in the main session than to brief an agent for.

## How to run it

Unchanged from v0.5. `npm run migrate` applies the one new migration. One new rule at start: with `AI_MODE=claude` the app refuses to start unless `ANTHROPIC_API_KEY` looks like a key (see "The repeated-email bug").

## Test results

All tests ran on throwaway local databases.

`npm run test:regressions` on the merged code: **1,910 checks passed, 1 failed, in 72 test files.** The one failure is `sec-11-phone-cleared`, a browser test that waits for the field app to notice an ended sign-in. Run by itself afterwards it passed 4 times out of 5. The v0.4 and v0.5 briefs already listed it as failing now and then on a busy computer; nothing in v0.6 changes the code it tests, apart from drafts being kept (which it does not look at). I did not find the cause of the timing.

| Acceptance test | Result |
| --- | --- |
| Field sync (10 entries with photos in airplane mode, now through the four steps) | 22 of 22 |
| Edit conflict | 14 of 14 |
| Switch apps | 13 of 13 |
| Password reset | 18 of 18 |
| Roles | 13 of 13 |
| Handoff (publish and CSV in 3 clicks) | 6 of 6 |

- **Page weight:** public pages are 42 to 139 KB on first load and the field app is 84 KB (71 KB in v0.5; the four steps added code). The limit is 1 MB.
- **Fresh clone** (`npm run check:clone`): passed.
- **AWS update script:** tried on a local database put back to the v0.5 state. The result has the same columns as the real migration, `npm run migrate` then reports nothing to do, and a second run is refused.

New regression tests: `v06-followup-once` (39 checks), `v06-forms` (35), `v06-password-eye` (13), `v06-email-logo` (20), `v06-manage-staff` (37), `v06-invite-password` (22), `v06-field-steps` (87).

One older test was wrong and is fixed: `app-05-07-field-app-details` compared a date in UTC with the phone's local date, so it failed every evening US time (it failed the same way on the v0.5 code).

## The repeated-email bug

### What happened on AWS

- **The error**, from `core.ai_call_log` on AWS (Jared's export, Dec 2): every triage call from 22:36 UTC on failed in under 150 ms with `401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"}}`.
- **The cause:** the Secrets Manager secret behind `ANTHROPIC_API_KEY` was saved as Key/value, so the app was handed JSON text instead of the key. From a laptop the same key and model worked (96 calls, no errors).
- **What was changed on AWS:** the team re-saved the secret as plaintext holding only the key. The AI works there now. Nothing else was changed.
- **Duplicate emails:** on AWS, inquiry 42 had 7 auto-replies and 7 owner notices, and inquiry 43 had 6 and 6, when Jared exported the rows on Dec 2. Neither had a triage row. The count may have gone up after the export, until the key was fixed. In the shared database no inquiry has more than one auto-reply or owner notice. No rows were deleted anywhere.

### What is fixed

- **Each follow-up email is sent once per inquiry, whoever asks.** Before sending the auto-reply or the "new inquiry" owner notice, the code claims it: under a short database lock for that inquiry it checks `crm.email_message` and, if there is none, writes the row. Only the one that got the row sends. This covers the first follow-up, recovery, "This is not spam", and several copies of the app at once.
- **A failed triage is recorded.** I chose two columns on `crm.inquiry` (`triage_attempts`, `triage_last_attempt_at`) over a "failed" row in `crm.ai_triage`. Every screen and the accuracy figures read `ai_triage` as "the AI's suggestion", and each would have needed a filter to skip failed rows.
- **Recovery is two separate jobs.** "Needs triage" asks the AI only and sends nothing: at most 3 failed tries per inquiry, at least 10 minutes apart, then one contact note, "AI triage was unavailable; assign by hand." "Needs an auto-reply" sends the missing email and never asks the AI.
- **The AI key is checked at start.** With `AI_MODE=claude` the app refuses to start when the key is empty, has a space, line break or quote mark, or does not start with `sk-ant-`. The message names the setting and never shows the value. The AWS mistake (JSON text) is caught by this.
- **Admins see AI failures.** The dashboard shows one red line when any AI call failed in the last 24 hours: how many, the latest message, when, and a link to the AI call log. Other roles do not see it.
- **Empty emails are refused.** `email.send()` will not send an email with an empty subject, text or HTML part; it saves the row as failed and logs it.
- **Notes say what happened.** "Auto-reply sent to submitter." is now written only when the send worked; otherwise the note says it failed. The same for "was notified by email". The documents already claimed this, but the code wrote "sent" either way.

### The blank copies

I could not see the AWS emails, so this is not confirmed. What I checked: the auto-reply template always produces a subject, a text part and an HTML part (a test now refuses to send otherwise), and every copy is made from the same template with the same name. The likely cause is the mail program: Gmail and iPhone Mail fold a message that repeats the one before it in the same conversation and show it as blank or as "...". To confirm, compare the stored bodies on AWS:

```sql
SELECT id, created_at, status, length(body) AS body_length
FROM crm.email_message
WHERE inquiry_id IN (42, 43) AND email_type = 'auto_reply'
ORDER BY id;
```

The same length on every row means the copies were identical and the mail program hid the repeats.

## What else was built

### New inquiries start unassigned

- The follow-up no longer assigns an owner. A returning contact keeps their owner, who still gets "New inquiry from one of your contacts", once.
- Assign and Assign All preselect the AI's suggested owner; if there is none, the inquiry type's usual owner; if that is empty too, nobody. The hint under the list says which it was.
- "This is not spam" sends the auto-reply and assigns nobody.
- The admin guide, technical guide, runbook, README, AI services note and the "Usual owner" hint in Manage Data say the new rule. `project-instructions/decisions.md` (around line 227) still describes the old rule; it is the team's file, so I left it.

### Simpler form errors

- One short red line with a small icon at the top of the form, no box and no list. "Please fill out all required fields." when every problem is an empty required field; the problem itself when there is one; otherwise "Please fix the fields marked in red."
- Each field with a problem has a red border, a red label, `aria-invalid`, and a few words under it ("Required", "Enter a valid email address"), tied to the input.
- Focus goes to the first field with a problem. A field's red state clears when it is changed, and the line goes with the last one.
- It works without JavaScript. The red is 8.6:1 on white and about 8:1 on the page background (measured in the test).
- It is used by every form that used the old summary (public, admin, sign-in), the public inquiry form, and the field app's own forms.

### Show password

An eye button inside every password field: sign-in, set password and reset password (both fields), and the Invite User temporary password. It is a real button that never submits, named "Show password" or "Hide password" with `aria-pressed`, 44 px, keeps the caret and focus, leaves `autocomplete` alone, and hides the field again on submit. Edge's own eye is hidden. Without JavaScript there is no button.

### Inquiry thank-you and the Contact page

- The "See Our Results" and "Contact the Office" links are gone from the thank-you pop-up and the thank-you page.
- The Contact page's quick message is sent in the background. The thank-you shows in the same pop-up with the Contact wording and its two steps; problems show on the form itself; a second message can be sent without reloading. Focus goes to the pop-up's heading and returns to Send Now. Without JavaScript the thank-you page is used, as before.

### HTML emails

The logo sits in its own white box with rounded corners and padding, and the box stays white in dark mode (including the Outlook overrides). The logo picture is now the transparent one. Checked in Chrome in light and dark mode for the auto-reply, invite, account ready and donor update emails: the box is white, with 16 px of space left and right and 12 px above and below. Screenshots: `docs/screenshots/v0.6/`.

### Admin site

- **Role chips:** a shared `.pill-list` gives 6 px between chips and 4 px between wrapped lines, on the Users page and wherever several chips sit together (contact, inquiry, entry and story pages).
- **Manage Staff:** on a project's page and its details pop-up, for admins. It lists active people with the Field staff role, with search; a deactivated person who is still assigned is shown as "(deactivated)". Save adds and removes only what changed, in one transaction, with one audit entry naming who was added and removed. 3 clicks. The user page and this page share one function (`src/services/assignments.js`).
- **Invite User:** the temporary password field shows only for "Set a password now". When hidden it is cleared and not sent. Without JavaScript it stays visible.

### Field app

- **Four steps:** Details and photos, People, Who is in each photo, Review, with a step indicator, Back and Next, and one address per step so the phone's back button goes to the previous step. Each step checks its own fields. Editing an unsent or sent-back entry opens on Review. What is saved and uploaded did not change.
- **Drafts:** an unfinished entry is saved on the phone on every change, with its photos, and reopens on the same step. "Draft saved" shows as a small hint. Cancel asks before discarding.
- **Date:** today's date could not be made to go missing on desktop Chrome; the old code set it on every path. The date is now set after the form is on the page as well as before, with `min` and `max` set first, and a draft never keeps an empty date. This is a likely fix, not a confirmed one.
- **Date width:** the date input now follows the other inputs' width in the field app and the admin site; checked at 360 px.
- **Header icon:** the color icon with a thin white border built into the picture. The installed-app icons were already the color ones.
- **New Pijin strings to check (51):** every key starting `step.`, `draft.`, `err.top.`, `err.short.`, `review.`, the new `form.` keys for people, switches and the photo step, and the reworded `form.noPeople`, `err.photoWho` and `err.storyConsent`.

### Added after this report: scroll bars and the sidebar (Dec 3)

Two changes Jared asked for after the build, CSS only:

- **Scroll bars** follow the site's colors instead of the browser's white or black: a teal bar on the page background on the admin site, the sign-in pages and the field app, and a light bar on the teal sidebar. They use the standard `scrollbar-color` property (Chrome, Edge, Firefox); Safari keeps its own bar. Pop-ups keep their hand-drawn bar, now teal. The public site was not changed.
- **Admin sidebar:** on a computer the box with the person's initials, name, roles and Sign Out stays at the bottom, and only the menu above it scrolls when the window is short. The phone layout is unchanged.

Test: `v06-scrollbars` (15 checks) passes, and so do the 7 related test files run with it (`a11y-*`, `v06-field-steps`, `v06-forms`, `v06-invite-password`, `v06-manage-staff`: 220 checks). The full regression suite was not run again after this change. Checked by eye in Chrome screenshots at 1280 x 520; not on a phone, where Android draws a thin bar over the page.

## Decisions to review

1. **A draft does not lock a shared phone.** Unsent entries block the next worker until they upload; a draft does not. If another worker signs in and nothing is unsent, the earlier worker's draft is deleted. A draft is only ever opened for the worker who started it.
2. **A draft is kept when an admin ends the worker's sign-in**, like unsent entries. It can hold names and photos of people, so it stays on the phone until the same worker signs in again or the phone is wiped by the next worker.
3. **`#/start/<project>`** replaces `#/new/<project>` for "new entry for this project", because `#/new/1` to `#/new/4` are now the steps.
4. **3 tries means 3 failed AI calls per inquiry in all**, counting the first one and any manual Retry.
5. **The short field messages are made from the full sentences** the routes already had (the first clause, or "Required"). With several problems at once, the detail of a sentence is in the field's tooltip and hint, not under the field.
6. **The email header goes dark in dark mode** so the white logo box stands out. The instructions allowed either.
7. **Manage Staff returns to the page it was opened from**, and only accepts Projects pages as that return address.
8. **Chip spacing was not applied** on the Site Management and University pages, where two chips rarely sit together.

## Open risks: not tested

- **A real phone:** the four steps, drafts, the date and its width on Android Chrome, the calendar picker, the switches with a screen reader.
- **Real mail programs in dark mode** (iPhone Mail, Gmail, Outlook): the logo box was checked in Chrome only.
- **AWS:** nothing in this version was run there.
- Everything listed in the v0.4 and v0.5 reports still stands.

## Database changes

One migration, `20261206000100_v06_triage_attempts`.

| Change | Why |
| --- | --- |
| `crm.inquiry.triage_attempts smallint NOT NULL DEFAULT 0`, CHECK `>= 0` | Counts failed AI triage calls; recovery stops at 3 |
| `crm.inquiry.triage_last_attempt_at timestamptz` | Recovery waits 10 minutes after it |

The field app's on-phone database went to version 2 (one new store, `drafts`); existing data on a phone is kept. The ERD gains the two columns.

## What I need from you

1. Run `project-instructions/v0.6/srandc_database_v0.5_to_v0.6.sql` on AWS before deploying v0.6.
2. A real-phone test of the new entry form, mainly the date and the drafts.
3. A native speaker's check of the new Pijin strings.
4. A look at the auto-reply in dark mode on an iPhone.
5. A look at "Decisions to review", mainly 1 and 2.
6. OneDrive will ask about deleted files (the temporary worktrees). Choose **Delete**.
