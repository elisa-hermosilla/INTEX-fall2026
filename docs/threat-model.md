# Threat model

**DRAFT – team to review**

December 1, 2026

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
2. Sign-in, emailed codes, invite links
3. The field app sync API (`/app/api/`)
4. The media route (`/media/`, `/documents/`)
5. Emailed links (invites, unsubscribe, progress reports)
6. The admin site

## Threats and what the system does

| Threat | Mitigation | Where |
| --- | --- | --- |
| Password guessing | bcrypt hashes. Account locks for 15 minutes after 5 failures. 30 sign-in attempts per IP per 15 minutes. The same error for unknown email and wrong password. | `src/services/accounts.js`, `src/routes/auth.js`, `src/middleware/security.js` |
| Stolen password | Second step: a 6-digit emailed code, valid 10 minutes, 5 tries. Stored as a keyed hash. | `src/services/accounts.js` |
| Stolen session cookie | Cookie is httpOnly, secure in production, SameSite=Lax. New session id at sign-in. Admin sessions end after 8 idle hours. Admins can end any session remotely. | `src/middleware/session.js`, `src/routes/admin/users.js` |
| Field app session used to reach the admin site | A 30-day field session is a different kind of session and is refused by the admin site. Field staff have no admin-site role. | `src/middleware/auth.js` |
| A user doing more than their role allows | Every admin route checks the permission on the server. Hiding a button is never the only control. | `src/middleware/auth.js` |
| Cross-site request forgery | A per-session token on every admin form. The sync API requires a custom header that other sites cannot send. | `src/middleware/security.js`, `src/routes/app/index.js` |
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
| Leaked database copy | Passwords are bcrypt. Codes, device tokens and invite tokens are stored only as keyed hashes. | `src/services/accounts.js` |
| Tampering with history | The audit log is append-only. The app role cannot update or delete it. | `db/srandc_database.sql` grants |
| Traffic read in transit | HTTPS redirect and HSTS in production. Database connections use TLS. | `src/middleware/security.js`, `src/db/config.js` |
| Secrets in the repository | All secrets come from environment variables. `.env` is ignored by git. | `src/config.js`, `.gitignore` |

## Remaining risks and recommendations

| Risk | Recommendation |
| --- | --- |
| Secrets were shared in chat during the build (database password, Supabase keys, Claude API key). | Rotate all of them before launch. See the runbook. |
| MFA is by email only. If a staff member's mailbox is taken over, so is the second step. | Require MFA on staff email accounts. Consider an authenticator app later. |
| There is no self-service password reset. An admin sends the link. | Acceptable for a small staff. Make sure at least two people hold the Admin role. |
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
