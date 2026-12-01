# Admin guide

**DRAFT – team to review**

December 1, 2026. Updated for version 0.2.

Check against the finished build before publishing.

This guide is for Solomon Rise & Care Association (SR&C) staff who use the admin site. You do not need a developer for anything described here.

## Contents

1. Signing in
2. Roles
3. The dashboard and how lists work
4. Inquiries and contacts
5. Field Entries
6. Photos & Consent
7. Site Management
8. Stories
9. Donor Newsletter
10. Projects & Businesses
11. University Board
12. Users & Access
13. Manage Data
14. Audit Log
15. Three common tasks, step by step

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
| Admin | Everything, including Users & Access, Manage Data, the Audit Log, erasing a contact, and CSV export. |
| Editor | Edit and publish site content, manage inquiries and contacts, review field entries, score university applications. |
| Viewer | Read the admin site. Cannot change anything. |
| Field staff | Use the SR&C app only. Cannot open the admin site. |

A person can hold more than one role. Admins can see and adjust what each role may do on the **Roles & Permissions** tab of **Users & Access**. The Admin role always keeps every permission.

## 3. The dashboard and how lists work

The first page after sign-in shows four numbers:

- open inquiries
- overdue inquiries (no reply after 5 business days)
- field entries waiting for review
- people served this quarter

Beside them it lists the inquiries assigned to you, with overdue ones first, any unassigned inquiries, and a chart of people served by quarter.

### The sidebar

Dashboard, Inquiries, Field Entries, Stories (with Photos & Consent under it), Donor Newsletter, Projects & Businesses, University Board and Site Management. Admins also see Users & Access, Manage Data and Audit Log.

### Every list works the same way

- **Tabs** across the top switch between the main views. Each tab shows a count.
- **Search** is always visible. Type and press Enter.
- **Filters** opens a small pop-up. A filter applies as soon as you choose it.
- **Clear filters** appears beside the search box when a search or filter is on.

Pages inside a section have a **Back** link at the top.

## 4. Inquiries and contacts

Everyone who sends a form on the public site becomes a **contact**. Each form they send is an **inquiry**. A person who writes twice with the same email is one contact with two inquiries.

### The inbox

**Inquiries** in the sidebar lists inquiries under three tabs:

- **Assigned to Me** (shown first): open inquiries you own.
- **Unassigned**: open inquiries with no owner.
- **All**: every inquiry.

Use **Filters** for type, status and pillar, and for showing overdue, spam or archived items. An **Overdue** badge marks an inquiry with no staff reply after 5 business days (Monday to Friday).

The type **Ask a question** is the short message form on the public Contact and Get Involved pages.

**All contacts** opens the list of people, with Active and Archived tabs.

### Status

Each contact moves through these statuses:

New → Contacted → In conversation → Partner/Donor → Closed

Change the status on the inquiry or contact page. Every change is kept in the history. If a Closed contact sends a new inquiry, they return to New automatically.

### Owner

The owner is the staff member responsible for the contact.

- A contact who already has an owner keeps them.
- Otherwise the system assigns the owner the AI suggests.
- If the AI suggests no one, the usual owner for that inquiry type is used. Admins set this under Inquiry types in Manage Data.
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

- **Archive** hides a contact from lists. Nothing is lost. Use the Archived tab of the contacts list to find and restore them.
- **Erase contact** (admins only) is for privacy requests. It replaces the name, email, phone and message text with "Erased". The rows stay so that counts remain correct. This cannot be undone.

### Export to CSV

Admins can export contacts with **Export CSV** on the Inquiries page. The file holds every contact that matches the search and filters, whichever tab is open. Every export is recorded in the audit log.

## 5. Field Entries

Field staff record entries in the SR&C app. Each entry arrives as **Pending**. Only **Approved** entries count in public results, pillar pages and the impact map.

### Reviewing an entry

1. Open **Field Entries**. The **Pending** tab is shown first. The other tabs are **Approved** and **Rejected**.
2. Select an entry. It opens on its own page with its details, photos, the people in it with their consent, and any warnings.
3. Choose one:
   - **Approve and publish.** The entry becomes public data.
   - **Edit entry.** Correct the project, date, numbers, note or location, then approve. Every edit is recorded with the old and new values.
   - **Reject.** You must write a note. The worker sees your note in the app.

After you approve or reject, the next entry in the list opens. **Previous** and **Next** move through the list in order, and **Back to list** returns to the tab and search you came from.

There is no bulk approve. Each entry is checked by a person.

### Photos

- A photo is published only if every person in it gave consent. A child needs a guardian's consent.
- You can **hide** one photo without rejecting the entry. A hidden photo never appears publicly.
- The screen shows how many photos have arrived, for example "2 of 3 photos received". The rest arrive when the worker's phone has signal.

### Possible duplicates

If two entries have the same project, date and type, the newer one is flagged. You see both side by side and choose **Reject as duplicate** or **Not a duplicate**.

### Change requests

Once an entry is uploaded, the worker cannot edit it. They send a **change request** with a reason. Change requests appear in the **Pending** tab with a **Change request** or **Conflict** badge. There is no separate list.

- You see the current values next to the requested values, with differences highlighted.
- **Accept** copies the new values into the entry. **Reject** needs a note.
- **Conflict.** If the entry was changed after the worker last saw it, or two requests overlap, the request is marked Conflict. You see the original, the current and the requested values, and you pick which value wins for each field. Nothing is overwritten without you choosing.

### Location

An entry with no location shows **No GPS**. You can set or correct the location with the map picker.

## 6. Photos & Consent

Each person shown in a photo or named in a story has a consent record: who agreed and when. For a child it also names the guardian.

**Photos & Consent**, under Stories in the sidebar, lists every photo with the people in it and whether it can be shown. Its tabs are **All Photos**, **Can Be Shown** and **Not Public**.

To withdraw consent:

1. Open **Photos & Consent**, or the entry the person appears in.
2. Find the person and select **Withdraw consent**.
3. Add the reason if you have one.

Everything showing that person leaves the public site at once. The withdrawal is recorded in the audit log.

## 7. Site Management

Open **Site Management**. The page lists every part of the public site you can edit, grouped under the page it belongs to (Home, About, Get Involved and so on).

1. Select a section. Only that section's fields open.
2. Change the text or photo. A bar appears saying **You have unsaved changes**.
3. Select **Preview** to see the section full screen as visitors will see it. It has an orange border and a "Preview" label. Press Escape or **Close** to return.
4. Select **Save Draft** to keep your work without changing the public site, or **Publish** to make it live.

If you try to leave with unsaved changes, the browser asks you first.

**History**, beside each page heading, lists every earlier version of that page. You can **Preview** any version. **Restore** turns an old version of the whole page into a new draft, which you then publish.

Headline numbers cannot be typed in. They are calculated from approved field entries.

### Writing long text

Long text fields have a small editor like a word processor. Its buttons give you headings, bold, italic, bulleted and numbered lists, and links. The usual keyboard shortcuts work, such as Ctrl+B for bold.

## 8. Stories

A public story is built by an editor from an approved Story entry.

1. Open **Stories**. The tabs are **Unapproved** (not yet published), **Current** (on the public site) and **Archived**.
2. Under **Approved story entries without a story**, choose an entry and write the public version. Do not include anything the person did not agree to share.
3. Choose a photo. Only photos with consent can be chosen.
4. Save the draft, then publish.

Each row has one-click buttons to move a story between tabs: **Publish**, **Unpublish**, **Archive** and **Restore**.

A story disappears from the public site automatically if anyone in it withdraws consent.

## 9. Donor Newsletter

1. Open **Donor Newsletter**, select **New newsletter** and choose a first and last day.
2. The system calculates the figures from approved entries in that period. The AI writes a draft around them. Figures that are zero are left out.
3. Edit the text. Each figure links to the entries behind it. If the AI typed a number itself instead of using a calculated figure, it is highlighted with a warning. Check it or remove it.
4. Approve the newsletter.
5. Use **Preview**, then **Send test to me**.
6. Select **Send to subscribers** and confirm the number of recipients.

Newsletters go only to contacts who opted in. Every email has an unsubscribe link.

## 10. Projects & Businesses

**Projects & Businesses** lists every project and business, on two tabs.

- Select a row to see its details in a pop-up: all its fields, its main photo and the field staff assigned to it.
- Admins can **Add**, **Edit**, and **Deactivate** or **Reactivate** a project or business. Deactivating keeps its history.

## 11. University Board

The page has three tabs: **Applications to Review**, **Progress Reports to Accept** and **Problems**.

- Post open problems for student teams with **New Problem** on the Problems tab. A problem can be Draft, Open or Closed.
- Teams apply through the public University Projects page. There are no student accounts.
- Reviewers score each application against the rubric. An editor or admin approves or declines.
- An approved team gets a private emailed link for submitting progress reports.
- Each milestone's funds are marked released only after its progress report is accepted.

## 12. Users & Access (admins)

Only admins create accounts. There is no self sign-up. The page has three tabs: **Users**, **Active Sign-ins** and **Roles & Permissions**.

The Users tab has two sections: admins, editors and viewers; and field staff. Each shows when the person last signed in.

To add a user:

1. Select **Invite User** in the section that fits. A short form opens with a fitting role already chosen.
2. Enter the name and email. Check the role and the app language. For field staff, choose their assigned projects.
3. Select **Send invite**. They get an email link, valid for 72 hours, to set their own password.

To set a temporary password yourself instead, use the **full form** link in the pop-up. The person must change that password at first sign-in.

Other tasks on a user's page:

- **Send set-password link** for a forgotten password or an expired invite.
- **Deactivate account.** The person is signed out everywhere and cannot sign in. Their history is kept. You can restore the account later.

**Active Sign-ins** shows who is signed in. **Sign out** ends a session remotely.

## 13. Manage Data (admins)

Manage Data covers records that have no screen of their own: organizations and partners (including partner logos and which partners show on the Home page), board members, documents, rubric criteria, provinces, countries and states, and the dropdown choices for inquiry types, types of support, giving ranges and document types.

- Each card says what the data is used for.
- Each has a list with search, and add and edit forms.
- Items are **archived**, not deleted. Use the Archived tab to restore one.

## 14. Audit Log (admins)

The Audit Log records who created, edited, archived, restored, published, erased or exported what, and when. Search it, or use **Filters** for user, table, action and period. More rows load as you scroll. Entries cannot be edited or deleted.

## 15. Three common tasks, step by step

Each task is at most three clicks from the dashboard.

### Publish an update to a page

1. Select **Site Management** in the sidebar.
2. Select the section and change the text.
3. Select **Publish** in the unsaved-changes bar.

### Approve a field entry

1. Select **Field Entries** in the sidebar.
2. Select a Pending entry and check it.
3. Select **Approve and publish**.

### Export the CRM to CSV (admins)

1. Select **Inquiries** in the sidebar.
2. Set any filters you want.
3. Select **Export CSV**. The file downloads.
