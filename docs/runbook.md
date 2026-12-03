# Runbook

**DRAFT – team to review**

December 2, 2026. Updated for version 0.5.

Check against the finished build before publishing.

Step-by-step instructions for common tasks. Commands are run from the project folder. "Environment variables" means the `.env` file on a developer's computer, or the environment properties of the Elastic Beanstalk environment in production.

## Everyday tasks

### Start the app on your computer

1. Install Node.js 24.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill it in. Ask a teammate for the database connection string. Never commit `.env`.
4. Run `npm run db:check`. It lists the tables if the database is reachable.
5. Run `npm run dev`.
6. Open `http://localhost:3000`. The admin site is at `/admin` and the field app at `/app/`. The terminal also prints the computer's address on the local network, which a phone on the same Wi-Fi can open. Offline mode, install, the camera and GPS only work over HTTPS, so test those on the deployed site.

In development the sign-in code is printed in the terminal where the app is running. Every email is also saved as an HTML file in `storage/dev-emails/`; the terminal prints the path.

If it does not start, see "If it doesn't start" in the README. Since version 0.4 the app checks every setting when it starts and stops with a message naming the setting if a value is not allowed (for example `NODE_ENV=prod`, or in production a missing or short `SESSION_SECRET`). To prove that the committed code runs on a clean computer, run `npm run check:clone`.

### Run migrations

1. Tell anyone sharing the database.
2. Run `npm run migrate`. It keeps all data. Use this, never `npm run db:setup`, on any database that holds data you want to keep.
3. Run `npm run db:check` to confirm the app still connects.

Version 0.4 added these migrations in `src/db/migrations/`:

| Migration | What it changes |
| --- | --- |
| `20261204000100_v04_foundation` | New table `core.form_submission`, so a form sent twice (double click, Back button) is acted on once |
| `20261204000150_v04_photo_review` | `core.photo` gets `needs_review`, `reviewed_at` and `reviewed_by`. A photo added to an already approved entry is not public until a reviewer accepts it |
| `20261204000200_v04_accounts` | `core.staff_user` gets `failed_sign_ins`, `failed_since` and `locked_until` (the lockout is now counted in one step); `core.trusted_device` gets `last_used_at` |
| `20261204000300_v04_field_app` | An index on `core.sign_in (session_sid)`, so the field app can find why a session ended quickly |
| `20261204000400_v04_entries_newsletter` | `core.photo.no_people` and the new consent rule in `report.v_publishable_photo` and `report.v_public_story`; "edited after approval" columns on `field.field_entry`; Donor Newsletter sending columns and `crm.email_message.donor_update_id`; table `cms.story_slug_history` |
| `20261204000500_v04_crm` | A one-word name is stored with an empty last name; existing rows with "-" are repaired |
| `20261204000600_v04_site` | `cms.content_version` gets `base_data`, `field_log` and `edit_no`; `uni.application_score.max_points`; `updated_at` on the tables Manage Data edits |
| `20261204000700_v04_public` | Rebuilt report views behind the public numbers, new view `report.v_people_employed_by_month`, indexes for photos and stories, unique organization names (duplicates merged), one university application per team per problem, `crm.inquiry.submitted_name`, corrected Home mission text |
| `20261204000800_v04_overdue_and_audit_protection` | A faster overdue-inquiry view, and a trigger that refuses UPDATE, DELETE and TRUNCATE on `core.audit_log` (the one exception is a contact erase) |
| `20261205000100_v05_text` (version 0.5) | Wording only, no structure: document type "Use of Funds", the sample document's title, the Documents introduction, the privacy retention sentence, and marked placeholders for invented board members and partners. Each change applies only where the old text is still there. |

The audit log trigger applies to every database role. If a developer must change the log by hand, that needs the trigger disabled by the database owner, and should be recorded.
### Reseed the demo data

This clears projects, field entries, contacts, inquiries, stories and university data, then rebuilds the demo. Staff accounts and the audit log are kept.

1. Tell the team. Their test data will be replaced.
2. If this computer (or bucket) does not have SR&C's photos in storage yet, run `npm run photos:import` first. It reads the photos from `project-instructions/` and needs to be run only once. Without it the seed uses placeholder pictures.
3. Run `npm run db:seed`.
4. The command prints the test accounts and their password.

Do not run `npm run db:setup` unless you mean to wipe the whole database. Both commands refuse to run when `NODE_ENV=production`.

### Create the first admin

A new database has no accounts. Create the first admin from the command line, on a computer or server that has the app's settings (`.env` or the environment):

```
npm run create-admin
```

It asks for a first name, last name, email and a password (typed twice, not shown). The password follows the same rules as everywhere else: at least 10 characters, not a common password, not the person's own name or email. The account has the Admin role and can sign in at once; an email that already has an account is refused. Everyone else is then invited from **Users & Access**.

The password is never written to a file, the log or the command line.

**Databases set up before version 0.7** have a starter account, `admin@example.org`, whose temporary password was published in the repository (it is still in the Git history). If that account still exists and is active:

1. Sign in as a real admin (create one with the command above if there is none).
2. Open **Users & Access**, open the starter account and select **Deactivate account**.

### Someone still sees an old icon

Browsers and phones store a site's icon for a long time. Since version 0.7 the icon addresses change whenever the artwork does, so this should only happen with icons stored before then.

- Browser tab icon: open the site and press Ctrl+F5. If it stays, clear the browser's cached images for the site.
- Installed field app on Android or a computer: it refreshes by itself within a few days of a change; to do it now, remove the app and install it again.
- Installed field app on an iPhone: it never refreshes. Remove it from the home screen and add it again.

After changing the artwork run `npm run brand:build`. It rebuilds the icon files and writes their new version into the field app's manifest.

### Reset a password

The person can do it themselves: **Forgot your password?** on the sign-in page emails a link that lasts 60 minutes and works once. Resetting signs them out everywhere and clears a lockout.

If they cannot (for example the reset email does not arrive):

1. Sign in as an admin and open **Users & Access**.
2. Open the person's page.
3. Select **Send set-password link**. The link lasts 72 hours and works once.

A locked account (5 wrong passwords or codes) can be unlocked by another admin with **Unlock** on the user's page. If the only admin is locked out, wait 15 minutes for the lockout to end. If the only admin has forgotten their password, a developer must set a new bcrypt hash in `core.staff_user.password_hash`. `[TBD: decide who at SR&C may do this]`

### Deactivate a user

1. Sign in as an admin and open **Users**.
2. Open the person's page and select **Deactivate account**.

They are signed out everywhere at once. Their entries, notes and history stay.

### Test on your computer without the shared database

Regression tests make junk rows and break things on purpose, so they never run against the shared database. They use a private PostgreSQL on this computer.

1. Install PostgreSQL 15 or newer. Only the programs are used; no service has to run. The script looks in the `PG_BIN` folder if you set it, then on `PATH`, then in `C:\Program Files\PostgreSQL\<version>\bin` on Windows or the usual Homebrew and Linux folders. If it finds nothing it says so.
2. Run `npm run test:regressions`. The first run creates the private server and builds a template database (baseline script, every migration, the demo seed), which takes a while. Each test then gets a fresh copy.
3. To run only some tests, add words: `npm run test:regressions -- sec-01 csrf`.

The private server listens only on 127.0.0.1, port 54331, and its files are in the temporary folder `srandc-testdb`. It never reads `DATABASE_URL`. Useful commands: `npm run testdb -- start`, `build`, `clone <name>`, `migrate <name>`, `url <name>`, `stop` and `destroy` (stops it and deletes its files). `node tests/run-local.js <name> <script>` runs any other test script against a fresh local copy.

The other test commands (`test:field-sync`, `test:conflict`, `test:handoff`, `test:reset`, `test:roles`, `test:switch`, `test:weight`, `test:slow3g`) use the database in `.env` and need Google Chrome. Run them through `tests/run-local.js` to keep them off the shared database.

### Clean up old records

`npm run cleanup` removes rows that have done their job:

- sign-in codes more than 1 day old;
- set-password and reset links used or expired more than 7 days ago;
- trusted devices revoked or expired more than 30 days ago;
- one-time form tokens more than 7 days old;
- sessions past their expiry time;
- failed sign-in rows more than 90 days old, and finished sign-ins more than 2 years old (the privacy policy says sign-in records are kept 2 years);
- emails in the email log (`crm.email_message`) more than 2 years old, the same limit as sign-in records (an AI reply draft that pointed at a removed email keeps its text);
- in development only, saved email files in `storage/dev-emails/` more than 7 days old.

It never touches the audit log, contacts, entries or photos. Run `npm run cleanup -- --dry-run` first to see the counts without removing anything. It is safe to run at any time and as often as you like.

**Schedule it.** Nothing else removes these rows, so the tables grow until it runs. The shortest age it uses is 1 day and the rows are small, so once a week is enough and once a month is acceptable. Run it with the production settings from one place only. `[TBD: how it is scheduled in production, and who owns it]`

### Check health

Open `[TBD: site address]/health`.

- `{"status":"ok","database":"ok"}` means the app and database are both working.
- A 503 answer with `"database":"unreachable"` means the app is running but cannot reach the database.
- No answer means the app itself is down.

The load balancer uses the same address for its health check.

### Read logs

- **On your computer:** the terminal running `npm run dev`.
- **In production:** `[TBD: Elastic Beanstalk log location or CloudWatch log group]`.

The app logs errors with their details on the server and shows visitors a plain message.

### Restarts and deploys

When the host stops the app, it stops taking new requests and waits up to 20 seconds for inquiry follow-ups that are still running (triage, auto-reply, owner email), then closes the database connections. If a follow-up is cut off anyway, the app finds it after the next start: about 15 seconds after start, and then every 10 minutes, it looks at inquiries from the last 24 hours. An inquiry with no triage gets another AI call (at most 3 failed tries, at least 10 minutes apart; then a note on the contact says "AI triage was unavailable; assign by hand."). An inquiry with no auto-reply gets one. These are two separate jobs since version 0.6: a failing AI can no longer cause an email, and each email is sent once per inquiry. It leaves inquiries younger than 2 minutes alone and does not retry an auto-reply that was tried and failed (the contact's notes say "Auto-reply failed"). The server log says "Ran the follow-up for N inquiries that had been missed" when it did something.

The two sidebar badges in the admin site are remembered for 30 seconds in each app process, and forgotten at once after any change made through that process. With more than one copy of the app running, a badge can be up to 30 seconds behind. This is expected.

## Changing modes

Each change is a configuration change followed by a restart. No code changes.

### Email: dev to Amazon SES

Every email the app sends is a branded HTML email with a plain-text copy. Admins can look at each one, with sample data, at **Email templates** in the admin site (`/admin/email-templates`). In dev mode nothing is sent: the text is printed in the terminal and the HTML is saved in `storage/dev-emails/` so it can be opened in a browser.

SES checklist. Work in the AWS console, in the same region the app will use (`AWS_REGION`).

**1. Verify the sending domain** `[TBD: domain and DNS owner]`

- In SES, create an identity for the domain (for example `srandc.org`), with Easy DKIM turned on.
- SES shows three CNAME records. Add all three to the domain's DNS. They are the DKIM records: they let mail programs check that an email really came from SR&C.
- Wait until the identity shows "Verified" (minutes to a day).

**2. Add SPF and DMARC records**

- SPF: set a custom MAIL FROM domain in SES (for example `mail.srandc.org`) and add the MX and TXT records SES shows for it. The TXT record is `v=spf1 include:amazonses.com ~all`.
- DMARC: add a TXT record named `_dmarc.<domain>`. Start with `v=DMARC1; p=none; rua=mailto:<an inbox SR&C reads>` so reports arrive but nothing is blocked. Move to `p=quarantine` once the reports look clean.
- Without these, Gmail and Outlook are likely to put the emails in spam.

**3. Request production access**

- A new SES account is in the "sandbox": it can only send to addresses that were verified one by one, and only a few hundred emails a day.
- In SES, open Account dashboard and choose "Request production access". Describe the mail: sign-in codes, replies to inquiries, and a newsletter people opt in to, each with an unsubscribe link.
- Until AWS approves (usually within a day), verify each tester's own address as an identity so they can receive mail.

**4. Give the app permission to send**

- Production (Elastic Beanstalk): add `ses:SendEmail` to the instance role. No keys go in the settings: the app uses the role.
- A laptop: put `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` for a user with only `ses:SendEmail` in `.env`. The app never contains credentials; the AWS SDK finds them itself.

**5. Set the environment variables**

(The settings for production in general are in the table under "Settings for production" below.)

| Variable | Value |
| --- | --- |
| `EMAIL_MODE` | `ses` |
| `EMAIL_FROM` | An address on the verified domain, address only, for example `no-reply@srandc.org` |
| `EMAIL_FROM_NAME` | The name people see. Default: Solomon Rise & Care Association |
| `EMAIL_REPLY_TO` | Optional. The inbox replies should go to, for example the office address |
| `AWS_REGION` | The SES region |
| `APP_BASE_URL` | The public address of the site, for example `https://srandc.org`. Every link and the logo in an email use it, so a wrong value means broken links and a missing logo |

Restart the app after changing them.

**6. Test**

- Sign in as an admin, open **Email templates**, pick a template and press **Send test email to me**. The page says whether SES accepted it, or shows SES's error message.
- SES has test addresses that never reach a real inbox and do not hurt the account's reputation. To try them, create a test contact or user with one of these addresses:
  - `success@simulator.amazonses.com`: accepted and delivered.
  - `bounce@simulator.amazonses.com`: accepted, then bounces.
  - `complaint@simulator.amazonses.com`: accepted, then marked as spam.
- Sign in on a new device. The code should arrive by email. Check `crm.email_message` for a row with status `sent`.
- Send a Donor Newsletter test to a Gmail address and confirm Gmail shows its own "Unsubscribe" link beside the sender. That link uses the `List-Unsubscribe` headers the newsletter carries.

Not handled by the app yet: SES bounce and complaint notices. Watch the SES reputation dashboard, and remove addresses that bounce.

### AI: mock to Claude

1. Create an API key in the Claude Console under an SR&C-owned account. `[TBD: account owner]`
2. Set `AI_MODE=claude` and `ANTHROPIC_API_KEY`. Leave `AI_MODEL` unset unless you mean to change the model (the default is `claude-haiku-5-5`).
   - The value must be only the key: it starts with `sk-ant-` and has no spaces, line breaks or quote marks.
   - On Elastic Beanstalk with Secrets Manager: store the secret as **Plaintext** holding only the key. A secret saved as Key/value is JSON text, and the app would be handed that text as its key.
3. Restart the app. Since version 0.6 it refuses to start if the key is missing or does not look like a key, and the message names the setting.
4. Send a test inquiry from the public form. The inquiry page should show a suggested triage. Check `core.ai_call_log` for a row with status `ok`.

To turn AI off, set `AI_MODE=mock` and restart.

### Storage: disk to S3

1. Create a private S3 bucket. Block all public access. `[TBD: bucket name]`
2. Give the app's instance role read, write and delete permission on that bucket only.
3. Copy any existing files from the storage folder to the bucket, keeping the same paths.
4. Set `STORAGE_MODE=s3`, `S3_BUCKET` and `AWS_REGION`.
5. Restart the app.
6. Open a page with photos. Upload a test photo in the admin site.

### Settings for production

The app refuses to start on a bad value and names the setting. Leaving a setting empty uses its default.

| Variable | What it does | Default | Allowed |
| --- | --- | --- | --- |
| `NODE_ENV` | `production` turns on secure cookies, the HTTPS redirect and HSTS | `development` | exactly `development`, `test` or `production` |
| `SESSION_SECRET` | Signs sessions, form tokens and unsubscribe links | none in production | at least 32 characters, not the development value |
| `APP_BASE_URL` | Public address. Used in emailed links and to build the HTTPS redirect | `http://localhost:<PORT>` | an address |
| `TRUST_PROXY` | How many proxies sit in front of the app. The app believes the `X-Forwarded-For` and `X-Forwarded-Proto` headers of exactly that many hops. Too low: every visitor looks like the load balancer, so the rate limits catch everyone together. Too high: a visitor can fake their address | 1 in production (one load balancer), 0 otherwise | whole number 0 to 10. Raise it only if a CDN or second proxy is added |
| `DISPLAY_TIMEZONE` | Time zone for dates and times in the admin site, emails and the CSV | `America/Denver` | any time zone name, for example `Pacific/Guadalcanal` |
| `DATABASE_URL` | PostgreSQL connection string | none, required | |
| `DATABASE_SSL` | TLS for the database connection | `true` | `true` or `false` in any letter case. Keep `true` on RDS |
| `DATABASE_CA_PATH` | AWS RDS CA bundle, so the server's certificate is verified | none | a file path |
| `DB_POOL_MAX` | Most database connections one app process may open. Multiply by the number of copies of the app and keep the total under the database's limit | 10 | whole number 1 to 100 |
| `PORT` | Port the app listens on | 3000 | whole number 1 to 65535 |
| `STORAGE_MODE` | `disk` or `s3`. `s3` also needs `S3_BUCKET` | `disk` | `disk`, `s3` |
| `AI_MODE` | `mock` (built-in sample answers) or `claude` (the Claude API) | `mock` | `mock`, `claude` |
| `ANTHROPIC_API_KEY` | The Claude API key. Checked at start when `AI_MODE=claude` | none | only the key: starts with `sk-ant-`, no spaces, line breaks or quote marks; a secret must hold it as plain text, not JSON |
| `AI_MODEL` | The Claude model | `claude-haiku-5-5` | a model name; leave unset for the default |

## When something goes wrong

### Email is not arriving

1. Open the email log at `/admin/data/emails` (it has no card on the Manage Data page), or query `crm.email_message`. A status of `failed` means the send was refused.
2. Check the server log for a line starting "Email to".
3. Check that `EMAIL_MODE` is `ses`, `EMAIL_FROM` is on the verified domain, and the SES account is out of the sandbox.
4. If emails are sent but land in spam, check SPF, DKIM and DMARC.

Nothing else stops when email fails. Inquiries are still saved. But staff cannot sign in on a new device without the emailed code, so treat a mail outage as urgent.

### If the AI stops working

Nothing is lost, and nobody gets a repeated email (fixed in version 0.6).

- New inquiries are saved and answered with the auto-reply, once. They show **Not triaged** with a **Retry** button and stay Unassigned for staff to assign.
- The app asks the AI again by itself, up to 3 failed tries per inquiry, 10 minutes apart. Then it stops and adds the note "AI triage was unavailable; assign by hand."
- Draft replies are not created. Staff write the reply themselves.
- A donor newsletter is created with its figures and an empty text area.

**How you find out.** On the dashboard, the bottom line of the AI Triage Accuracy widget (admins only) says how many triage calls worked in the past 24 hours, for example "AI Triage was successful 0 out of 12 times in the past 24 hours (0%)". A low figure means the AI is failing. The line counts triage calls only; failed draft replies and newsletter drafts show in the AI call log. The error messages are in the AI call log at `/admin/data/ai-calls`, or from this query:

```sql
SELECT created_at, feature, model, status, latency_ms, left(error_message, 300) AS error
FROM core.ai_call_log
WHERE status <> 'ok'
ORDER BY id DESC
LIMIT 10;
```

| The error says | Cause | Fix |
| --- | --- | --- |
| 401, "Invalid bearer token" | The key setting holds something that is not a bare key: JSON text from a Key/value secret, the secret's ARN, or a key in quotes. This happened on AWS on Dec 2, 2026 | Re-save the secret as Plaintext with only the key, then restart. Version 0.6 refuses to start on such a value |
| 401, "invalid x-api-key" | A wrong or revoked key | Set the right key |
| "Could not resolve authentication method ..." | No key at all | Set `ANTHROPIC_API_KEY`. Version 0.6 refuses to start without it |
| 404, "model: ..." | `AI_MODEL` names a model that does not exist | Remove `AI_MODEL` or set `claude-haiku-5-5` |
| "Connection error.", or status `timeout` | The servers cannot reach `api.anthropic.com` | Allow outbound HTTPS (security group, NAT) |
| 400 or 429 about credit or rate | The Anthropic account | Check billing and limits |

To stop the failures while you fix it, set `AI_MODE=mock` and restart: inquiries then get the built-in sample triage. When the service is back, use **Retry** on the inquiries that show Not triaged.

### Sync is failing for a field worker

1. Ask what the app shows.
   - **Offline:** they have no signal. Entries are safe on the phone.
   - **Sign in to upload:** their sign-in ended. They sign in again where there is signal.
   - **"This account does not have the Field staff role":** give them the Field staff role on their user page. Entries already on the phone are kept and upload afterwards.
   - **Needs attention** on an entry: the server refused it. They open the entry, read the message, fix it and save.
2. Ask them to open **Settings** and tap **Sync now** while they have signal.
3. Check that their account is active in **Users**.
4. Warn them not to clear browser data or uninstall the browser while entries are waiting.

### The database is unreachable

1. Open `/health` to confirm.
2. Check the database status in the AWS console. `[TBD: RDS instance name]`
3. Check that the database security group still allows the app's instances.
4. Check that the credentials in the environment match those in AWS Secrets Manager.
5. If the database was restarted, the app reconnects by itself. Restart the app if it does not.

### Restore from a backup

`[TBD: RDS backup settings: retention period, backup window, and whether point-in-time recovery is on]`

1. In the AWS console, restore the latest automated backup or a point in time to a **new** database instance.
2. Check the restored data.
3. Point the app at the new instance by updating the database setting, then restart.
4. Record the date and result of the test restore here: `[TBD: date and outcome of the pre-launch restore test]`

Photos and documents are in S3, not in the database. `[TBD: S3 versioning or backup setting]`

## Releasing

### Deploy a new version

Before sharing or merging a branch, run `npm run check:clone`. It clones the branch into a temporary folder, installs packages and loads the app, so a file that was never committed fails there and not on a teammate's computer.

1. Merge the change into `main` through a pull request.
2. Run the migrations against the production database **before** the new code receives traffic: `npm run migrate` with the production settings. `[TBD: who runs this and from where]`
3. Deploy the new version to Elastic Beanstalk. `[TBD: deploy command or console steps]`
4. Open `/health`, then sign in and check one page of each part: public, admin and field app.

The field app updates itself. Phones download the new version in the background and use it the next time the app is opened.

### Change the logo

The files in `public/brand/` are made from the original artwork by a script, at the sizes the pages show.

1. Put the new artwork in `brand-kit/` (same file names as before; see `brand-kit/README.md`). The site is built from `brand-kit/png/`; replace the matching files in `svg/`, `pdf/` and `source/` too, so the kit stays one set.
2. Run `npm run brand:build`. It rewrites the logo, favicon and app icon files in `public/brand/`.
3. Commit the changed files and deploy. Installed field apps pick up the new icons by themselves.

The horizontal `logo-full-*` artwork received in December 2026 misspells "Association" as "Assocation", so the site shows the icon with the name as text beside it. When corrected files arrive, see the note at the top of `scripts/build-brand.js`.

### Rotate secrets

Do this at handoff, and whenever a secret may have been seen by someone who should not have it. Secrets shared in chat during the build should be rotated before launch.

| Secret | How to rotate | Effect |
| --- | --- | --- |
| `SESSION_SECRET` | Set a new long random value and restart. | Everyone is signed out. Trusted devices, unused invite links, pending codes and unsubscribe links stop working. |
| Database password | Change it in RDS and Secrets Manager, update the app setting, restart. | Brief reconnect. |
| `ANTHROPIC_API_KEY` | Create a new key, update the setting, restart, delete the old key. | None. |
| Supabase keys and password | Reset in the Supabase dashboard. | Development only. |
