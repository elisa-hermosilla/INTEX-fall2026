# Threat model

**DRAFT – team to review**

December 1, 2026. Updated for version 0.3.

Check against the finished build before publishing.

A short review of what could go wrong, what the system does about it, and what is left to do.

## What we are protecting

| Asset | Why it matters |
| --- | --- |
| Photos and stories of community members, and their consent records | These are people in small communities, including children. Showing someone who did not agree, or after they withdrew, is the most serious harm this system could cause. |
| Contact data (donors, funders, partners, applicants) | Names, emails, phone numbers and messages sent in confidence. |
| Staff accounts | An admin account can publish to the site, export the CRM and manage users. |
| Integrity of public results | Donors and funders rely on the numbers. A false number damages trust. |
| Availability for field staff | Work recorded offline must not be lost. |

## Who might cause harm

- **Automated bots:** form spam, password guessing.
- **A curious or malicious outsider:** tries to read private photos, guess links or take over an account.
- **A signed-in user going beyond their role:** for example a viewer trying to publish.
- **A lost or shared phone:** someone else opens the field app.
- **Honest mistakes:** a wrong number approved, a photo published without consent.

## Entry points

1. Public forms (inquiry, contact, university application)
2. Sign-in, emailed codes, invite links, the forgot-password and reset-password pages
3. The field app sync API (`/app/api/`)
4. The media route (`/media/`, `/documents/`)
5. Emailed links (invites, password resets, unsubscribe, progress reports)
6. The admin site

## Threats and what the system does

| Threat | Mitigation | Where |
| --- | --- | --- |
| Password guessing | bcrypt hashes. Account locks for 15 minutes after 5 failures. 30 sign-in attempts per IP per 15 minutes. The same error for unknown email and wrong password. | `src/services/accounts.js`, `src/routes/auth.js`, `src/middleware/security.js` |
| Stolen password | Second step: a 6-digit emailed code, valid 10 minutes, 5 tries. Stored as a keyed hash. | `src/services/accounts.js` |
| Stolen session cookie | Cookie is httpOnly, secure in production, SameSite=Lax. New session id at sign-in. Admin sessions end after 8 idle hours. Admins can end any session remotely. | `src/middleware/session.js`, `src/routes/admin/users.js` |
| Field app session used to reach the admin site | A 30-day field session is a different kind of session and is refused by the admin site, even for someone who holds both kinds of role. Field staff alone have no admin-site role. | `src/middleware/auth.js` |
| Any staff account used to record field entries | The field app and every `/app/api` route need the Field staff role. Other signed-in users get 403. After sign-in, admin-site users land on `/admin` whatever link they started from, unless they also hold Field staff. | `src/middleware/auth.js`, `src/routes/app/index.js`, `src/routes/auth.js` |
| Finding out who has an account through "Forgot your password" | The page shows the same message for every address. The email is sent in the background, so the answer takes the same time either way. Deactivated users get no email. | `src/routes/auth.js`, `src/services/password-reset.js` |
| A stolen or guessed reset link | The link holds a 32-byte random token. Only its keyed hash is stored. It works once, for 60 minutes, and a newer request cancels it. The reset page sets `Referrer-Policy: no-referrer` so the token is not passed on to other sites. Attempts with a bad or expired link are recorded in the audit log without the token. | `src/services/password-reset.js`, `src/routes/auth.js` |
| Reset emails used to flood a colleague, or to guess tokens | Reset requests: 5 per IP per hour and 3 per email address per hour. When the per-address limit is reached nothing is sent and the page looks the same. The reset page shares the sign-in limit of 30 per IP per 15 minutes. | `src/middleware/security.js` |
| Another website submitting the forgot-password or reset form | Both forms carry a token kept in the visitor's anonymous session, checked on submit. | `src/middleware/security.js`, `src/routes/auth.js` |
| An attacker who knew the old password staying signed in | A completed reset ends every session of that user and deletes their trusted devices. The person gets a "your password was changed" email. The emailed sign-in code is still required afterwards. | `src/services/password-reset.js` |
| A user doing more than their role allows | Every admin route checks the permission on the server. Hiding a button is never the only control. | `src/middleware/auth.js` |
| Cross-site request forgery | A per-session token on every admin form. The sync API requires a custom header that other sites cannot send. | `src/middleware/security.js`, `src/routes/app/index.js` |
| Someone unsubscribing another person from the newsletter | The unsubscribe address holds a signed token for that one contact. Mail programs' one-click unsubscribe sends a POST with no CSRF token; it relies on the same signed token and can do nothing except stop a newsletter. | `src/routes/public/updates.js` |
| Script injection through email content or the email preview | Templates escape every value. Markdown in replies and newsletters is rendered with raw HTML off. The preview page is admin only; each email is shown in a sandboxed frame served with its own strict content security policy, so nothing in it can run scripts or send forms. | `src/email/render.js`, `src/routes/admin/emails.js` |
| Script injection in content | EJS escapes output. Markdown is rendered with raw HTML disabled. A content security policy allows only our own scripts. | `src/services/markdown.js`, `src/middleware/security.js` |
| SQL injection | All queries use Knex parameter binding. | throughout |
| A photo shown without consent, or after withdrawal | Public pages read `report.v_publishable_photo`. Every image request re-checks it. Images are never served straight from storage. | `src/routes/media.js`, migration `20261201000100` |
| Guessing photo addresses | Photo ids are random UUIDs, and unpublished photos need a staff session. | `src/routes/media.js` |
| Form spam and floods | Hidden honeypot field. 5 submissions per IP per hour. AI spam flag. | `src/middleware/security.js`, `src/services/inquiries.js` |
| Entries recorded under the wrong person | The server sets `recorded_by` from the session. The phone states whose queue it is uploading, and a mismatch is refused. | `src/routes/app/index.js` |
| Duplicate or lost entries on a bad connection | The phone makes the ids. Repeats are harmless. Items leave the phone only after the server confirms. | `public/app/js/sync.js`, `src/routes/app/index.js` |
| False public numbers | Numbers are calculated by database views from approved entries only. They cannot be typed in. Every review edit is audited. | `report` views, `src/services/audit.js` |
| Private data sent to the AI | Triage and drafts receive the inquiry text but not the email or phone. Donor newsletters receive figure labels and stories with names removed. No beneficiary records or photos are sent. | `src/services/inquiries.js`, `src/ai/claude.js` |
| AI output reaching the public unchecked | Nothing AI-written is sent or published without a person's action. | CRM and donor newsletter screens |
| Leaked database copy | Passwords are bcrypt. Codes, device tokens, invite tokens and password reset tokens are stored only as keyed hashes. In production the saved copy of a code, invite or reset email holds a short note, not the code or link. | `src/services/accounts.js`, `src/services/password-reset.js`, `src/email/index.js` |
| Tampering with history | The audit log is append-only. The app role cannot update or delete it. | `db/srandc_database.sql` grants |
| Traffic read in transit | HTTPS redirect and HSTS in production. Database connections use TLS. | `src/middleware/security.js`, `src/db/config.js` |
| Secrets in the repository | All secrets come from environment variables. `.env` is ignored by git. | `src/config.js`, `.gitignore` |

## Remaining risks and recommendations

| Risk | Recommendation |
| --- | --- |
| Secrets were shared in chat during the build (database password, Supabase keys, Claude API key). | Rotate all of them before launch. See the runbook. |
| MFA is by email only. If a staff member's mailbox is taken over, so is the second step. | Require MFA on staff email accounts. Consider an authenticator app later. |
| Password reset depends on the person's mailbox. Whoever controls the mailbox can reset the password, and already receives the sign-in codes. | Require MFA on staff email accounts. Make sure at least two people hold the Admin role. |
| In development, every email is also written as a file in `storage/dev-emails/`, including sign-in codes and reset links. | Development only (`EMAIL_MODE=dev`); the folder is ignored by Git. Never run production in dev mode. Delete the folder when a laptop changes hands. |
| The per-address reset limit can be used to block a colleague's reset emails for up to an hour. | Accepted. An admin can still send a set-password link from the user's page. |
| The emails have only been viewed in Chrome, and SES sending is untested. | Send each template through SES to real mail programs before launch (the Email templates page has "Send test email to me"). |
| Rate-limit counters are kept in memory on each instance. With several instances the real limit is higher than the stated one. | Acceptable for abuse protection. Add AWS WAF rate rules if abuse appears. |
| In development the database connection is encrypted but the server certificate is not verified. | In production set `DATABASE_CA_PATH` to the AWS RDS CA bundle so it is verified. |
| A lost phone gives access to the field app for up to 30 days and to entries waiting on it. | Use a screen lock. An admin can end the session under Users. |
| The service worker caches the app shell. A bad release stays on phones until the next open. | Test the field app before each release. |
| Consent depends on the worker reading the statement honestly. | Train field staff. Reviewers check consent before approving. |
| The Pijin text, including the consent statement, is an unreviewed draft. | Have a Pijin speaker review it before field use. Consent given on a mistranslated statement may not be valid. |
| The privacy erase does not remove text a staff member typed into notes. | Check notes by hand when erasing a contact. |
| Uploaded documents are served as PDF without scanning. | Only staff can upload. Keep it that way. |
| Backups and restore are not yet proven. | `[TBD: confirm automated daily backups and record one tested restore]` |
| No automated dependency or security scanning. | Run `npm audit` before each release. `[TBD: owner]` |
