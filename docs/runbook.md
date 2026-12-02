# Runbook

**DRAFT – team to review**

December 1, 2026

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

If it does not start, see "If it doesn't start" in the README. To prove that the committed code runs on a clean computer, run `npm run check:clone`.

### Run migrations

1. Tell anyone sharing the database.
2. Run `npm run migrate`.
3. Run `npm run db:check` to confirm the app still connects.

### Reseed the demo data

This clears projects, field entries, contacts, inquiries, stories and university data, then rebuilds the demo. Staff accounts and the audit log are kept.

1. Tell the team. Their test data will be replaced.
2. If this computer (or bucket) does not have SR&C's photos in storage yet, run `npm run photos:import` first. It reads the photos from `project-instructions/` and needs to be run only once. Without it the seed uses placeholder pictures.
3. Run `npm run db:seed`.
4. The command prints the test accounts and their password.

Do not run `npm run db:setup` unless you mean to wipe the whole database. Both commands refuse to run when `NODE_ENV=production`.

### Create the first admin

The baseline script creates one admin account, `admin@example.org`, with a temporary password written in a comment near the end of `db/srandc_database.sql`.

1. Sign in with that account.
2. Open **Users** and invite the real admin with their own email and the Admin role.
3. Sign in as the new admin.
4. Open the starter account and select **Deactivate account**.

### Reset a password

The person can do it themselves: **Forgot your password?** on the sign-in page emails a link that lasts 60 minutes and works once. Resetting signs them out everywhere and clears a lockout.

If they cannot (for example the reset email does not arrive):

1. Sign in as an admin and open **Users & Access**.
2. Open the person's page.
3. Select **Send set-password link**. The link lasts 72 hours and works once.

If the only admin is locked out, wait 15 minutes for the lockout to end. If the only admin has forgotten their password, a developer must set a new bcrypt hash in `core.staff_user.password_hash`. `[TBD: decide who at SR&C may do this]`

### Deactivate a user

1. Sign in as an admin and open **Users**.
2. Open the person's page and select **Deactivate account**.

They are signed out everywhere at once. Their entries, notes and history stay.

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
2. Set `AI_MODE=claude` and `ANTHROPIC_API_KEY`. Leave `AI_MODEL` as it is unless you mean to change the model.
3. Restart the app.
4. Send a test inquiry from the public form. The inquiry page should show a suggested triage. Check `core.ai_call_log` for a row with status `ok`.

To turn AI off, set `AI_MODE=mock` and restart.

### Storage: disk to S3

1. Create a private S3 bucket. Block all public access. `[TBD: bucket name]`
2. Give the app's instance role read, write and delete permission on that bucket only.
3. Copy any existing files from the storage folder to the bucket, keeping the same paths.
4. Set `STORAGE_MODE=s3`, `S3_BUCKET` and `AWS_REGION`.
5. Restart the app.
6. Open a page with photos. Upload a test photo in the admin site.

## When something goes wrong

### Email is not arriving

1. Open the email log at `/admin/data/emails` (it has no card on the Manage Data page), or query `crm.email_message`. A status of `failed` means the send was refused.
2. Check the server log for a line starting "Email to".
3. Check that `EMAIL_MODE` is `ses`, `EMAIL_FROM` is on the verified domain, and the SES account is out of the sandbox.
4. If emails are sent but land in spam, check SPF, DKIM and DMARC.

Nothing else stops when email fails. Inquiries are still saved. But staff cannot sign in on a new device without the emailed code, so treat a mail outage as urgent.

### The AI service is down

Nothing is lost.

- New inquiries are saved and show **Not triaged** with a **Retry** button.
- Draft replies are not created. Staff write the reply themselves.
- A donor newsletter is created with its figures and an empty text area.

Check `core.ai_call_log` for rows with status `error` or `timeout` and their messages. When the service is back, use **Retry** on the waiting inquiries.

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

1. Put the new artwork in `project-instructions/Logos/` (same file names as before; see `Logos/README.md`).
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
