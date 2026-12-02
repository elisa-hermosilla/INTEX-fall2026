# Admin guide

**DRAFT – team to review**

December 1, 2026. Updated for version 0.3.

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

Where you land after signing in:

- Admins, Editors and Viewers always land on the admin site.
- People who hold only the Field staff role land in the SR&C app.

Things to know:

- **Trust this device for 30 days.** Tick this on your own computer and you will not be asked for a code on that device for 30 days. Do not tick it on a shared computer.
- **Resend code.** If the email does not arrive, you can send a new code after 60 seconds.
- **Lockout.** After 5 wrong passwords the account locks for 15 minutes. Wait, or ask an admin.
- **Forgotten password.** Select **Forgot your password?** under the password box. See below. An admin can also send you a new set-password link from your user page.
- **Time limit.** The admin site signs you out after 8 hours without activity.
- Every sign-in attempt is recorded.

### Forgot your password

1. On the sign-in page, select **Forgot your password?**
2. Enter your work email and select **Send the link**.
3. The page always says "If that email has an account, we've sent a link to reset the password." It says this for every address, so nobody can use the form to find out who has an account.
4. Open the email and select **Choose a new password**. The link works once and lasts 60 minutes.
5. Type the new password twice and select **Save password**.
6. Sign in with the new password. You are still asked for the emailed code.

When you reset your password:

- You are signed out on every other device, and "Trust this device" is forgotten everywhere.
- A lockout from wrong passwords is cleared.
- You get a second email saying your password was changed. If you did not change it, tell an admin at once.

If the link has expired or was already used, the page says so and offers **Send a new link**. Asking again cancels any earlier link. Deactivated accounts get no email.


## 2. Roles

| Role | Can do |
| --- | --- |
| Admin | Everything, including Users & Access, Manage Data, the Audit Log, erasing a contact, and CSV export. |
| Editor | Edit and publish site content, manage inquiries and contacts, review field entries, score university applications. |
| Viewer | Read the admin site. Cannot change anything. |
| Field staff | Use the SR&C app and record entries. This role alone cannot open the admin site. |

A person can hold more than one role. Admins can see and adjust what each role may do on the **Roles & Permissions** tab of **Users & Access**. The Admin role always keeps every permission.

**Only people with the Field staff role can open the SR&C app.** An admin, editor or viewer who also needs to record entries is given the Field staff role as well, on their user page. People with both kinds of role see a **Field app** item in the sidebar, and an **Admin site** button on the app's home screen.

## 3. The dashboard and how lists work

The first page after sign-in shows four numbers:

- open inquiries
- overdue inquiries (no reply after 5 business days)
- field entries waiting for review
- people served this quarter

Beside them it lists the inquiries assigned to you, with overdue ones first, any unassigned inquiries, and a chart of people served by quarter.

### The sidebar

Dashboard, Inquiries, Field Entries, Stories, Photos & Consent, Donor Newsletter, Projects & Businesses, University Board and Site Management. People who also hold the Field staff role see **Field app**. Admins also see Users & Access, Manage Data, Audit Log and Email templates.

### Every list works the same way

- **Tabs** across the top switch between the main views. Each tab shows a count.
- **Search** is always visible. Type and press Enter.
- **Filters** opens a small pop-up. A filter applies as soon as you choose it.
- **Clear filters** appears beside the search box when a search or filter is on.

Pages inside a section have a **Back** link at the top.

### Pop-ups for short forms

Short forms open in a pop-up over the page you are on, so you do not lose your place. Examples: editing a contact, adding a note, changing a status or an owner, writing a reply, a new university problem, inviting a user, and adding or editing a project or a Manage Data record.

- **Save** saves and closes the pop-up. **Cancel** closes it without saving.
- You can also close it with the **X** at the top right, the Escape key, or a click outside it.
- If you typed something and try to close, it asks "Close without saving your changes?" first.
- If something is wrong, for example a missing name, the message shows inside the pop-up and what you typed stays.

Long forms still open as full pages: Site Management sections, stories, a Donor Newsletter draft and field entry review.

### Messages

After you save, a message such as "Changes saved." appears at the top of the page. Select the **X** on it to dismiss it. It is gone anyway when you move to another page.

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

To change it, select **Change status** on the inquiry or contact page. A pop-up opens with the next status in the sequence already chosen. Pick a different one if you need to, then select **Save**. Closing a contact is one of the choices, and it is not final. Every change is kept in the history. If a Closed contact sends a new inquiry, they return to New automatically.

### Owner

The owner is the staff member responsible for the contact.

- A contact who already has an owner keeps them.
- Otherwise the system assigns the owner the AI suggests.
- If the AI suggests no one, the usual owner for that inquiry type is used. Admins set this under Inquiry types in Manage Data.
- If there is still no owner, the inquiry shows as **Unassigned** on every editor's and admin's dashboard.

The **Owner** box on the inquiry and contact pages shows the current owner. Select **Change owner**, choose a person in the pop-up and select **Save**. The new owner gets an email.

### Notes and replies

- Select **Add note** to record a call or a decision. You can delete your own notes. Admins can delete any note.
- Select **Reply** on the inquiry page to write to the person. A pop-up opens with a box for your message. **Draft with AI** in the same pop-up writes a first draft for you to edit. Nothing is sent until you select **Send reply** and confirm.
- When you send a reply, the system records the time. That is what clears the Overdue badge.
- **Edit record** on either page opens the contact's details in a pop-up. **Add contact** on the contacts list does the same for a new person.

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

1. Open **Field Entries**. The **Pending** tab is shown first. The other tabs are **Approved** and **Rejected**. Each tab shows 50 entries a page.
2. Select an entry. It opens on its own page with its details, photos, the people in it with their consent, and any warnings.
3. Choose one:
   - **Approve and publish.** The entry becomes public data.
   - **Edit entry.** Correct the project, date, numbers, note or location, then approve. Every edit is recorded with the old and new values.
   - **Reject.** You must write a note. The worker sees your note in the app.

After you approve or reject, the next entry in the list opens. **Previous** and **Next** move through the whole list in order, and **Back to list** returns to the tab, search and page you came from.

There is no bulk approve. Each entry is checked by a person.

If two reviewers decide the same entry at the same moment, the first decision counts. The second reviewer sees "Already approved by" or "Already rejected by" with the first reviewer's name, and nothing changes. Pressing a button twice does the action once.

### Editing an entry that is already approved

You can correct an approved entry. It stays approved and the public numbers update at once. The entry page then shows **Edited after approval by** with your name and the time, beside **Reviewed by**. The audit log keeps the old and new values.

If a number changes by more than ten times (for example 12 to 999), the form asks you to check a box to confirm before it saves.

If someone else saved the same entry while you had the form open, your save is not applied. You see "Someone else changed this while you were editing" with their values beside yours. Check them, then save again.

### Photos

- A photo is published only if every person in it gave consent. A child needs a guardian's consent.
- **No identifiable people** is shown only when the field worker chose that for the photo. If nobody was marked in a photo and the worker did not choose it, the photo counts as showing everyone recorded on the entry. It is public only when all of them gave consent.
- You can **hide** one photo without rejecting the entry. A hidden photo never appears publicly.
- The screen shows how many photos have arrived, for example "2 of 3 photos received". The rest arrive when the worker's phone has signal. An entry holds at most 10 photos.
- **New photos.** A photo that arrives after the entry was approved is not public. The entry returns to the **Pending** tab with a **New photos** badge. Its own status stays Approved. Open it and choose **Accept** or **Hide** for each new photo. Then the entry leaves the Pending tab.

Consent is not changed on this page. See **Photos & Consent**.

### Possible duplicates

If two entries have the same project, date and type, the newer one is flagged. You see both side by side and choose **Reject as duplicate** or **Not a duplicate**. A flagged entry cannot be approved until you choose.

An entry is also flagged when a reviewer's edit gives it the same project, date and type as another entry. The flag goes away by itself when the other entry is rejected.

### Change requests

Once an entry is uploaded, the worker cannot edit it. They send a **change request** with a reason. Change requests appear in the **Pending** tab. There is no separate list.

- **Change request waiting** means a worker asked for a change and nobody has decided yet. The small line under the row says when the entry itself is already approved.
- **Rejected, change requested** means the entry was rejected and the worker has asked to correct it. If you accept the request, the entry returns to Pending for a new decision.
- **Conflict** means the request needs you to choose between values. See below.

The Pending tab lists only what is waiting for a decision: entries not yet reviewed, entries with an undecided change request or conflict, and approved entries with new photos. Once you decide, the entry leaves the tab. The number on the Pending tab, the badge beside Field Entries in the sidebar and the number on the dashboard are always the same.

- You see the current values next to the requested values, with differences highlighted.
- **Accept** copies the new values into the entry. **Reject** needs a note.
- **Conflict.** If the entry was changed after the worker last saw it, or two requests overlap, the request is marked Conflict. You see the original, the current and the requested values, and you pick which value wins for each field. Nothing is overwritten without you choosing.
- If two reviewers decide the same request at the same moment, the first decision counts and the second reviewer sees "Already decided by" with the first reviewer's name.

### Location

An entry with no location shows **No GPS**. You can set or correct the location with the map picker.

## 6. Photos & Consent

Each person shown in a photo or named in a story has a consent record: who agreed and when. For a child it also names the guardian.

**Photos & Consent** in the sidebar lists every photo and whether it can be shown. Its tabs are **All Photos**, **Can Be Shown** and **Not Public**.

Select a photo to open a pop-up listing the people in it. Each person has a check mark and "Consent given", or an X and "No consent". When a photo is not public, the pop-up lists every reason.

This is the only place where consent is changed.

To withdraw consent:

1. Open **Photos & Consent** and select a photo the person appears in.
2. Beside the person, select **Withdraw consent**. A confirmation page explains what will happen.
3. Add the reason if you have one, and confirm.

Everything showing that person leaves the public site at once. The withdrawal is recorded in the audit log.

To record consent again (after a withdrawal made by mistake, or when the person agrees later):

1. Open **Photos & Consent** and select a photo the person appears in.
2. Beside the person, select **Record consent again** (or **Record consent** if none was ever recorded).
3. Write how consent was obtained. This note is required. For a child, name the guardian who agreed.

Today becomes the consent date. The earlier withdrawal, your name and your note stay in the audit log.

To remove a person from a photo (admins only): if someone was linked to a photo they are not in, select **Remove from this photo** beside their name and give the reason. The person stays on the field entry and their consent record does not change. Do not use this for someone who really is in the photo.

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

1. Open **Stories**. The tabs are **Unapproved** (not yet published), **Current** (on the public site) and **Archived**. Each tab shows 50 stories a page.
2. Under **Approved story entries without a story**, choose an entry and write the public version. Do not include anything the person did not agree to share.
3. Choose a photo. Only photos with consent can be chosen. Pictures placed inside the story text must come from this site.
4. Check the **Photos and consent** box. It shows the entry's photos and one line:
   - **Consent given**: everyone recorded on the entry agreed.
   - **Consent is not complete**, with the reason. The story cannot be on the public site until that changes.
   - **No people recorded**: the field worker recorded nobody, so nobody's consent is on record.
5. Save the draft, then publish.

**Stories with no people recorded.** To publish one, you must check the box **No identifiable person is named or shown in this story**. Read the text and look at the photo first. If a person could be recognized, do not publish. Your confirmation is recorded in the audit log. In the list, the button for such a story reads **Check and publish** and opens the story.

After you publish, the message says whether the story is on the public site. If it is not, it lists the reasons. A story that is not public cannot be **featured** on the home page.

To change someone's consent, go to **Photos & Consent**.

Each row has one-click buttons to move a story between tabs: **Publish**, **Unpublish**, **Archive** and **Restore**. An archived story cannot be edited, published or unpublished until you restore it.

A story disappears from the public site automatically if anyone in it withdraws consent, and returns when consent is recorded again.

**Web address name.** If you change a story's web address name, the old address keeps working and leads to the new one. A name made only of digits is not used.

If someone else saved the same story while you had it open, your save is not applied. You see "Someone else changed this while you were editing" with their values beside yours. Check them, then save again.

## 9. Donor Newsletter

1. Open **Donor Newsletter**, select **New newsletter** and choose a first and last day.
2. Select **Create draft**. The system calculates the figures from approved entries in that period and the AI writes a draft around them. This takes a few seconds: the button shows "Drafting…" and pressing it twice makes one newsletter. Figures that are zero are left out.
3. Edit the text. Write a figure as a placeholder, for example {{F1}}. Each figure links to the entries behind it.
   - Anything that looks like a placeholder but is not valid, such as {{f1}} or {F2}, is highlighted and must be fixed before you can approve.
   - If the AI typed a number itself instead of using a calculated figure, it is highlighted with a warning. Check it or remove it. Dates, years, times, phone numbers and list numbers are not flagged.
   - The text can hold 20,000 characters. A longer text is refused with a message. Nothing is cut.
4. Approve the newsletter.
5. Use **Preview**, then **Send test to me**.
6. Select **Send to subscribers** and confirm the number of recipients.

**Figures have changed since this draft was created.** Each time you open, approve or send a newsletter, its figures are calculated again. If an entry in the period was approved, rejected or edited since, this message appears with the old and new values. You cannot approve or send until you select **Refresh figures**. Then read the text again. If the newsletter was already approved, refreshing returns it to draft.

Two figures are counted differently from the rest. **New stories published** counts only stories that are on the public site now. **Active SR&C businesses (as of today)** is today's number of active businesses. It does not come from entries in the period.

**Sending.** The status is **Sending** while emails go out, and the page shows how many are sent, failed and remaining. Anyone who unsubscribes while emails are going out is left out. If sending stops part-way (for example the server restarts), the page says so and shows **Continue sending**. Nobody who already received the newsletter gets it again. When every email is sent or failed, the status becomes **Sent**.

Newsletters go only to contacts who opted in. Every email has an unsubscribe link.

If someone else saved the same draft while you had it open, your save is not applied. You see "Someone else changed this while you were editing" with their text beside yours.

## 10. Projects & Businesses

**Projects & Businesses** lists every project and business, on two tabs.

- Select a row to see its details in a pop-up: all its fields, its main photo and the field staff assigned to it.
- Admins can **Add**, **Edit**, and **Deactivate** or **Reactivate** a project or business. Add and Edit open in a pop-up. Deactivating keeps its history.

## 11. University Board

The page has three tabs: **Applications to Review**, **Progress Reports to Accept** and **Problems**.

- Post open problems for student teams with **New Problem** on the Problems tab. The form opens in a pop-up, with the word-processor style editor for the description. Editing a problem works the same way. A problem can be Draft, Open or Closed.
- Teams apply through the public University Projects page. There are no student accounts.
- Reviewers score each application against the rubric. An editor or admin approves or declines.
- An approved team gets a private emailed link for submitting progress reports.
- Each milestone's funds are marked released only after its progress report is accepted.

## 12. Users & Access (admins)

Only admins create accounts. There is no self sign-up. The page has three tabs: **Users**, **Active Sign-ins** and **Roles & Permissions**.

The Users tab has two sections: admins, editors and viewers; and field staff. Each shows when the person last signed in.

To add a user:

1. Select **Invite User** in the section that fits. The form opens in a pop-up with a fitting role already chosen.
2. Enter the name and email. Check the roles. For field staff, check the app language and choose their assigned projects.
3. Leave **Send an invite** chosen and save. They get an email link, valid for 72 hours, to set their own password.

To set a temporary password yourself instead, choose **Set a password now** in the same form. The person must change that password at first sign-in.

### Choosing assigned projects

On the invite form and on a user's page, assigned projects have a search box.

- Type part of a project's name to shorten the list, then tick the project.
- Each chosen project appears above the box as a small label. Select the label to remove it.
- A line under the labels says how many projects are chosen.

### Roles and the SR&C app

- Admin, Editor and Viewer open the admin site.
- Only Field staff can open the SR&C app and record entries.
- For someone who needs both, tick both roles. They then get the **Field app** item in the sidebar and the **Admin site** button in the app.

Other tasks on a user's page:

- **Send set-password link** for an expired invite, or for someone who cannot use **Forgot your password?** themselves.
- **Deactivate account.** The person is signed out everywhere and cannot sign in. Their history is kept. You can restore the account later.

**Active Sign-ins** shows who is signed in. **Sign out** ends a session remotely.

### Email templates

**Email templates** in the sidebar shows every email the system sends: sign-in code, invite, password reset, inquiry replies, the Donor Newsletter and the university emails. Each is shown as the person will see it, and as plain text, filled with made-up sample details. Looking at them sends nothing.

**Send test email to me** sends the chosen email, with the sample details, to your own address. Use it to check that email is working.

## 13. Manage Data (admins)

Manage Data covers records that have no screen of their own: organizations and partners (including partner logos and which partners show on the Home page), board members, documents, rubric criteria, provinces, countries and states, and the dropdown choices for inquiry types, types of support, giving ranges and document types.

- Each card says what the data is used for.
- Each has a list with search. Adding and editing open in a pop-up.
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
