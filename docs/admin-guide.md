# Admin guide

**DRAFT – team to review**

December 1, 2026

Check against the finished build before publishing.

This guide is for Solomon Rise & Care Association (SR&C) staff who use the admin site. You do not need a developer for anything described here.

## Contents

1. Signing in
2. Roles
3. The dashboard
4. Inquiries and contacts
5. Field entries
6. Consent
7. Editing the public site
8. Stories
9. Donor updates
10. University project board
11. Users
12. Manage data
13. Audit log
14. Three common tasks, step by step

## 1. Signing in

The admin site is at `[TBD: site address]/admin`. Field staff use the same account in the SR&C app.

1. Go to the admin site. You are sent to the sign-in page.
2. Enter your work email and password. Select **Continue**.
3. Check your email for a 6-digit code. It is valid for 10 minutes.
4. Enter the code. Select **Verify and sign in**.

Things to know:

- **Trust this device for 30 days.** Tick this on your own computer and you will not be asked for a code on that device for 30 days. Do not tick it on a shared computer.
- **Resend code.** If the email does not arrive, you can send a new code after 60 seconds.
- **Lockout.** After 5 wrong passwords the account locks for 15 minutes. Wait, or ask an admin.
- **Forgotten password.** Ask an admin. They send you a link to set a new one.
- **Time limit.** The admin site signs you out after 8 hours without activity.
- Every sign-in attempt is recorded.

## 2. Roles

| Role | Can do |
| --- | --- |
| Admin | Everything, including managing users and roles, Manage data, the audit log, erasing a contact, and CSV export. |
| Editor | Edit and publish site content, manage inquiries and contacts, review field entries, score university applications. |
| Viewer | Read the admin site. Cannot change anything. |
| Field staff | Use the SR&C app only. Cannot open the admin site. |

A person can hold more than one role. Admins can see and adjust what each role may do under **Roles and permissions**. The Admin role always keeps every permission.

## 3. The dashboard

The first page after sign-in shows four numbers:

- open inquiries
- overdue inquiries (no reply after 5 business days)
- field entries waiting for review
- people served this quarter

It also lists the inquiries assigned to you, with overdue ones first, and any unassigned inquiries.

## 4. Inquiries and contacts

Everyone who sends a form on the public site becomes a **contact**. Each form they send is an **inquiry**. A person who writes twice with the same email is one contact with two inquiries.

### The inbox

**Inquiries** in the sidebar lists inquiries. You can filter by type, status, pillar and owner. An **Overdue** badge marks an inquiry with no staff reply after 5 business days (Monday to Friday).

### Status

Each contact moves through these statuses:

New → Contacted → In conversation → Partner/Donor → Closed

Change the status on the inquiry or contact page. Every change is kept in the history. If a Closed contact sends a new inquiry, they return to New automatically.

### Owner

The owner is the staff member responsible for the contact.

- A contact who already has an owner keeps them.
- Otherwise the system assigns the owner the AI suggests.
- If the AI suggests no one, the usual owner for that inquiry type is used. Admins set this in Manage data.
- If there is still no owner, the inquiry shows as **Unassigned** on every editor's and admin's dashboard.

You can change the owner at any time. The new owner gets an email.

### Notes and replies

- Add notes to a contact to record calls and decisions. You can delete your own notes. Admins can delete any note.
- When you send a reply from the inquiry page, the system records the time. That is what clears the Overdue badge.

### AI suggestions

For each new inquiry the AI suggests a type, a pillar, a likely value, whether it is spam, and an owner. It also drafts a first reply.

- **A person always decides.** You can accept or change every suggestion. Changes are recorded so SR&C can measure how accurate the AI is.
- **Nothing is sent automatically.** A draft reply goes out only when you edit it and select Send.
- If the AI is not available, the inquiry shows **Not triaged** with a **Retry** button. Everything else still works.

### Archiving and erasing

- **Archive** hides a contact from lists. Nothing is lost. Use the Archived filter to find and restore them.
- **Erase contact** (admins only) is for privacy requests. It replaces the name, email, phone and message text with "Erased". The rows stay so that counts remain correct. This cannot be undone.

### Export to CSV

Admins can export the contacts currently shown, with the same filters applied. Every export is recorded in the audit log.

## 5. Field entries

Field staff record entries in the SR&C app. Each entry arrives as **Pending**. Only **Approved** entries count in public results, pillar pages and the impact map.

### Reviewing an entry

1. Open **Field entries**. The Pending list is shown first.
2. Select an entry. You see its details, photos, the people in it with their consent, and any warnings.
3. Choose one:
   - **Approve.** The entry becomes public data.
   - **Edit entry.** Correct the project, date, numbers, note or location, then approve. Every edit is recorded with the old and new values.
   - **Reject.** You must write a note. The worker sees your note in the app.

There is no bulk approve. Each entry is checked by a person.

### Photos

- A photo is published only if every person in it gave consent. A child needs a guardian's consent.
- You can **hide** one photo without rejecting the entry. A hidden photo never appears publicly.
- The screen shows how many photos have arrived, for example "2 of 3 photos received". The rest arrive when the worker's phone has signal.

### Possible duplicates

If two entries have the same project, date and type, the newer one is flagged. You see both side by side and choose **Reject as duplicate** or **Not a duplicate**.

### Change requests

Once an entry is uploaded, the worker cannot edit it. They send a **change request** with a reason.

- You see the current values next to the requested values, with differences highlighted.
- **Accept** copies the new values into the entry. **Reject** needs a note.
- **Conflict.** If the entry was changed after the worker last saw it, or two requests overlap, the request is marked Conflict. You see the original, the current and the requested values, and you pick which value wins for each field. Nothing is overwritten without you choosing.

### Location

An entry with no location shows **No GPS**. You can set or correct the location with the map picker.

## 6. Consent

Each person shown in a photo or named in a story has a consent record: who agreed and when. For a child it also names the guardian.

To withdraw consent:

1. Open the entry or story the person appears in, or **Stories and consent**.
2. Find the person and select **Withdraw consent**.
3. Add the reason if you have one.

Everything showing that person leaves the public site at once. The withdrawal is recorded in the audit log.

## 7. Editing the public site

Open **Site management**.

1. Pick a page.
2. Edit the text beside the preview.
3. Select **Save draft**. Visitors still see the published version.
4. When it is ready, an editor or admin selects **Publish**.

**Version history** lists every earlier version. **Restore** turns an old version into a new draft, which you can then publish.

Headline numbers cannot be typed in. They are calculated from approved field entries.

### Markdown basics

Long text fields use Markdown, a simple way to format text. The toolbar adds these for you.

| You type | You get |
| --- | --- |
| `**bold**` | **bold** |
| `*italic*` | *italic* |
| `[link text](https://example.org)` | a link |
| `- item` on each line | a bulleted list |
| a blank line | a new paragraph |

Use **Preview** to check how it will look.

## 8. Stories

A public story is built by an editor from an approved Story entry.

1. Open **Stories and consent**.
2. Choose an approved story entry and write the public version. Do not include anything the person did not agree to share.
3. Choose a photo. Only photos with consent can be chosen.
4. Save the draft, then publish.

A story disappears from the public site automatically if anyone in it withdraws consent.

## 9. Donor updates

1. Open **Donor updates** and choose a start and end date.
2. The system calculates the figures from approved entries in that period. The AI writes a draft around them.
3. Edit the text. Each figure links to the entries behind it. If the AI typed a number itself instead of using a calculated figure, it is highlighted with a warning. Check it or remove it.
4. Approve the update.
5. Use **Preview**, then **Send test to me**.
6. Select **Send to subscribers** and confirm the number of recipients.

Updates go only to contacts who opted in to the newsletter. Every email has an unsubscribe link.

## 10. University project board

- Post open problems for student teams. A problem can be Draft, Open or Closed.
- Teams apply through the public form. There are no student accounts.
- Reviewers score each application against the rubric. An editor or admin approves or declines.
- An approved team gets a private emailed link for submitting progress reports.
- Each milestone's funds are marked released only after its progress report is accepted.

## 11. Users (admins)

Only admins create accounts. There is no self sign-up.

To add a user:

1. Open **Users** and select **Invite user**.
2. Enter the name and email. Choose roles and the app language. For field staff, choose their assigned projects.
3. Choose how they get in:
   - **Send an invite.** They get an email link, valid for 72 hours, to set their own password.
   - **Set a password now.** You type a temporary password and tell them. They must change it at first sign-in.

Other tasks on a user's page:

- **Send set-password link** for a forgotten password or an expired invite.
- **Deactivate account.** The person is signed out everywhere and cannot sign in. Their history is kept. You can restore the account later.

**Active sign-ins** shows who is signed in. **Sign out** ends a session remotely.

## 12. Manage data (admins)

Manage data covers records that have no screen of their own: projects and businesses, organizations and partners, board members, documents, pillar goals, rubric criteria, provinces, regions and the dropdown lists.

- Each has a list with search, and add and edit forms.
- Items are **archived**, not deleted. Use the Archived filter to restore one.

## 13. Audit log (admins)

The audit log records who created, edited, archived, restored, published, erased or exported what, and when. Filter by user, table, action and date. Entries cannot be edited or deleted.

## 14. Three common tasks, step by step

Each task is at most three clicks from the dashboard.

### Publish an update to a page

1. Select **Site management** in the sidebar.
2. Select the page and change the text. Select **Save draft**.
3. Select **Publish**.

### Approve a field entry

1. Select **Field entries** in the sidebar.
2. Select a Pending entry and check it.
3. Select **Approve**.

### Export the CRM to CSV (admins)

1. Select **Inquiries** in the sidebar.
2. Set any filters you want.
3. Select **Export CSV**. The file downloads.
