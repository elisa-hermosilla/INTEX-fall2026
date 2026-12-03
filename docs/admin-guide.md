# Admin guide

**DRAFT – team to review**

December 2, 2026. Updated for version 0.5.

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
2. Enter your work email and password. Select **Continue**. The eye button inside a password box shows what you typed; select it again to hide it.
3. Check your email for a 6-digit code. It is valid for 10 minutes.
4. Enter the code. Select **Verify and sign in**.

Where you land after signing in:

- Admins, Editors and Viewers always land on the admin site.
- People who hold only the Field staff role land in the SR&C app.

Things to know:

- **Trust this device for 30 days.** Tick this on your own computer and you will not be asked for a code on that device for 30 days. Do not tick it on a shared computer.
- **Resend code.** If the email does not arrive, you can send a new code after 60 seconds.
- **Lockout.** After 5 wrong passwords or wrong codes the account locks for 15 minutes. Wait, or ask an admin to select **Unlock** on your user page. Trying again while locked does not make the lock longer. A locked account, a wrong password and an unknown email all show the same message, so the page never tells anyone whether an account exists.
- **Times.** Dates and times on the admin site, in emails and in the CSV are shown in US Mountain time. A developer can change this with the `DISPLAY_TIMEZONE` setting.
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

Each inquiry number is the number of rows in the list its card opens. "Open" means a real inquiry (not spam) from a contact whose status is New, Contacted or In conversation. "Overdue" means no staff reply after 5 business days. Archived and erased contacts are never counted. Closing, archiving or erasing a contact changes every number at once, because they all come from the same rule. The two badges in the sidebar (your open inquiries and entries waiting for review) are remembered for up to 30 seconds, and are refreshed at once after any change you make, so another person's change can take up to 30 seconds to show on your badge. The list the badge opens is always up to date.

Under the four numbers are the widgets (since version 0.7):

- **Assigned to me** and **Unassigned:** open inquiries in the same order as the inbox (overdue first, the longest-waiting at the top).
- **Entries to review:** the field entries waiting for review, the oldest upload first. Its number is the same as the card above and the badge in the sidebar.
- **Inquiries by status:** how many inquiries are at each status (New, Contacted, In conversation, Partner/Donor, Closed). Each line opens the inbox filtered to that status.
- **People served by quarter:** the chart.
- **University board to-do:** applications waiting for a decision and progress reports waiting to be accepted. Each row opens the application.
- **Field staff last sync** (admins only): each active field worker, how many projects they have, and when their phone last synced. Someone who has never synced, or not for 7 days, is at the top and flagged. Each row opens the person in Users & Access.
- **AI Triage Accuracy** (admins only): see "AI triage" in section 4.

A list widget shows 5 rows. When there are more, scroll inside the widget to see the rest; the link at the bottom of the widget stays where it is and opens the full list. A widget loads up to 50 rows and then says, for example, "Showing 50 of 63".

The widgets are packed into columns, so a short widget has the next one right under it. They read down the first column, then the next. On a phone they are in one column.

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
- If something is wrong, for example a missing name, one short red line at the top says so, and each box with a problem turns red with a few words under it, such as "Required". The cursor goes to the first one. The red goes away as soon as you change the box. Every form on the site works this way (since version 0.6), and what you typed stays.

Long forms still open as full pages: Site Management sections, stories, a Donor Newsletter draft and field entry review.

### Messages

After you save, a message such as "Changes saved." appears at the top of the page. Select the **X** on it to dismiss it. It is gone anyway when you move to another page.

## 4. Inquiries and contacts

**Assigning inquiries (version 0.5).** On the Inquiries page every row has **Open**. A row with no owner also has **Assign**: it shows a short preview of the inquiry and a list of people, with an owner already chosen: the one the AI suggested, or else the usual owner for that type of inquiry (the hint under the list says which). If there is neither, nobody is chosen. Pick someone and press **Save**. On the **Unassigned** tab, **Assign All** lists every unassigned inquiry that matches your search and filters (the oldest 100 if there are more). Use **Set all to** to fill every row at once, change any row you like, and press **Save**. Rows left on "Leave unassigned" stay unassigned. If a colleague assigned one while you were looking, it is skipped and named in the message. Each new owner gets one email listing everything they received. A person with two unassigned inquiries appears as one row, because the owner belongs to the contact.

Everyone who sends a form on the public site becomes a **contact**. Each form they send is an **inquiry**. A person who writes twice with the same email is one contact with two inquiries.

### The inbox

**Inquiries** in the sidebar lists inquiries under three tabs:

- **Assigned to Me** (shown first): open inquiries you own.
- **Unassigned**: open inquiries with no owner.
- **All**: every inquiry.

Use **Filters** for type, status and pillar, and for showing only open items, only overdue items, spam or archived items. An **Overdue** badge marks an inquiry with no staff reply after 5 business days (Monday to Friday). The number on each tab follows the search and filters you set, and so does the tab when you select it. The number beside **Inquiries** in the sidebar is the number of open inquiries assigned to you, which is the list that item opens.

Search ignores capital letters, accents and the style of an apostrophe, and matches words in any order: "iro grace" finds Grace Iro, and "faasavalu" finds Fa’asavalu.

The type **Ask a question** is the short message form on the public Contact and Get Involved pages.

**All contacts** opens the list of people, with Active and Archived tabs.

### Status

Each contact moves through these statuses:

New → Contacted → In conversation → Partner/Donor → Closed

To change it, select **Change status** on the inquiry or contact page. A pop-up opens with the next status in the sequence already chosen. Pick a different one if you need to, then select **Save**. Closing a contact is one of the choices, and it is not final. Every change is kept in the history. If a Closed contact sends a new inquiry, they return to New automatically.

### Owner

The owner is the staff member responsible for the contact.

- A contact who already has an owner keeps them. That owner gets an email when the contact sends a new inquiry.
- Every other new inquiry starts **Unassigned** (since version 0.6). It shows on the Unassigned tab and on every editor's and admin's dashboard until someone assigns it with **Assign** or **Assign All**.
- Nothing is assigned automatically. The AI's suggested owner, and the usual owner for the inquiry type (admins set this under Inquiry types in Manage Data), are only chosen for you in the Assign pop-ups. You can change them.

The **Owner** box on the inquiry and contact pages shows the current owner. Select **Change owner**, choose a person in the pop-up and select **Save**. The new owner gets an email.

### Notes and replies

- Select **Add note** to record a call or a decision. You can delete your own notes. Admins can delete any note written by a person. System notes (for example "Auto-reply sent to submitter") record what the app did and cannot be deleted.
- Notes and inquiries on a contact are shown 25 at a time, with **Newer** and **Older** links.
- Select **Reply** on the inquiry page to write to the person. A pop-up opens with a box for your message. Nothing is sent until you select **Send reply** and confirm. The question is not asked when the box is empty; the pop-up simply says to write the reply first. If you press a button twice, or twice at the same moment, the reply is sent once.
- **Draft with AI** in the same pop-up writes a first draft for you to edit. If you have already typed something, it asks before replacing your text. Without JavaScript the page keeps your text and offers a **Replace my text with an AI draft** button.
- If you choose **This is not spam** on a flagged inquiry, the follow-up that was skipped runs: the sender gets the automatic reply, and the contact's owner, if they have one, is emailed. No owner is assigned: the inquiry waits on the Unassigned tab like any other new inquiry. Doing it twice does not send anything twice.
- If your session ends while a pop-up is open, you are taken to sign in. What you typed is kept in your browser for an hour, and after signing in you return to the same page with the pop-up open and your text in it.
- When you send a reply, the system records the time. That is what clears the Overdue badge.
- **Edit record** on either page opens the contact's details in a pop-up. **Add contact** on the contacts list does the same for a new person. A person with one name can be saved with the last name left empty.
- If someone else saved the contact while you were editing, your save is not written. The pop-up shows what they saved beside what you typed, and you decide. The newsletter box is never changed by a form you opened earlier unless you changed that box yourself.
- If a contact's owner has been deactivated, or their country or state has been turned off, the form shows it as "Name (deactivated)" and keeps it until you choose someone else. Deactivated people and places are not offered for other contacts.
- Saving a form with no changes says "No changes".

### AI suggestions

For each new inquiry the AI suggests a type, a pillar, a likely value, whether it is spam, and an owner. It also drafts a first reply.

- **A person always decides.** You can accept or change every suggestion. Changes are recorded so SR&C can measure how accurate the AI is.
- **Nothing is sent automatically.** A draft reply goes out only when you edit it and select Send.
- If the AI is not available, the inquiry shows **Not triaged** with a **Retry** button. Everything else still works: the sender still gets the automatic reply, once. The app tries the AI again by itself, up to three times, ten minutes apart. If it still fails, a note on the contact says "AI triage was unavailable; assign by hand."
- At the bottom of the **AI Triage Accuracy** widget on the dashboard, admins see how the AI did in the last day: "AI Triage was successful 18 out of 20 times in the past 24 hours (90%)", with a link to the AI call log, where each failed call has its error message. (Since version 0.7; version 0.6 showed a red notice at the top of the dashboard instead.)
- The current owner comes first (since version 0.7). If the contact already has an owner, the triage shows that owner and never suggests someone else, and **Accept** never changes who owns the contact.
- Admins also see an **AI Triage Accuracy** card on the dashboard (since version 0.7). It counts the inquiries the AI sorted that staff have reviewed in the last 90 days, and shows how often staff kept the AI's suggestion for the type, the pillar, the spam flag and the owner. "Owner" means staff picked the owner the AI suggested. With fewer than 5 reviewed inquiries it says "Not enough reviewed inquiries yet."
- Once someone has accepted or changed the suggestion, **Accept** and **Retry** are refused, so a decision is never overwritten. Use **Change** to edit it.

### Archiving and erasing

- **Archive** hides a contact from lists. Nothing is lost. Use the Archived tab of the contacts list to find and restore them.
- **Erase contact** (admins only) is for privacy requests. You must type ERASE to confirm. It replaces the person's name, email, phone, job title, messages, staff notes, draft replies and stored email text with "Erased", and removes the link to their organization and region. The person's name is also removed from email subjects, system notes and the Audit Log. This is the one time the Audit Log is changed: earlier entries about the person are rewritten, and a new entry records how many. A university team's application stays with its scores, but its team name, university and proposal are replaced with "Erased". The organization itself stays. The contact is closed and read-only, and its inquiries stop counting as open or overdue. The rows stay so that counts remain correct. This cannot be undone. The erase finds the person by the name, email and phone on their record, so check by hand for other spellings.

### Export to CSV

Admins can export contacts with **Export CSV** on the Inquiries page and on the contacts list. It opens a pop-up with two choices, each showing how many contacts it holds:

- **Export this view (N contacts)**: exactly what is on the screen you came from, with its tab, search and filters. From the inbox that is the contacts who have an inquiry in the list.
- **Export all contacts (N contacts)**: every contact, ignoring the tab, search and filters, including contacts staff added who never sent an inquiry. Archived and erased contacts are left out.

Without JavaScript, the same choices are two ordinary links on a page. Both files have the same columns and are named `sr-c-contacts-YYYY-MM-DD.csv`. Dates in the file are the days shown on screen (in the display time zone), not UTC days. Phone numbers such as +677 12345 are written as typed; any other cell that starts with =, +, - or @ gets a leading apostrophe so a spreadsheet cannot run it as a formula. Every export is recorded in the audit log with the choice that was used.

### Error pages

An error page inside the admin site (not found, not allowed, "This form has expired", a request that was too large) keeps the sidebar and the Sign out button, and has a link back to the dashboard. A field worker who opens the admin site is told so and given a link to the app. An account with no role is told: "Your account has no role yet. Ask an SR&C admin."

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

**Version 0.5:** the page shows one card for each page of the public site. Click a card to see that page's sections; opening one closes the other. Home is open when you arrive.

Open **Site Management**. The page lists every part of the public site you can edit, grouped under the page it belongs to (Home, About, Get Involved and so on).

1. Select a section. Only that section's fields open.
2. Change the text or photo. A bar appears saying **You have unsaved changes**.
3. Select **Preview** to see the section full screen as visitors will see it. It has an orange border and a "Preview" label. Press Escape or **Close** to return.
4. Select **Save Draft** to keep your work without changing the public site, or **Publish** to make it live.

If you try to leave with unsaved changes, the browser asks you first.

**One draft per page.** A page (or a project, board member or focus area) has a single draft, however many sections it has. Publishing therefore makes every section with unpublished changes live, including a section someone else has not finished. Before anything goes live, **Publish** opens a confirm page that lists each section with changes, who edited it and when, for example "Publishing will also publish: Our history (edited by Mele, Dec 1)". Select **Publish** there to go ahead, or **Cancel** to go back. The blue banner at the top of each section says the same: which sections have a draft, and who made it. To throw a draft away, use **Discard the draft**.

**Only what you changed is published.** A draft remembers the published text it started from. Publishing applies only the fields the draft changed, so a correction made elsewhere in the meantime (for example a board member's title fixed under Manage Data) is not undone.

**Two people at once.** If someone else saved the section you are editing after you opened it, your save is not written. A yellow box shows their text beside yours, and your text stays in the form. Look, adjust if needed, and select **Save Draft** again. Two people editing different sections of the same page do not get in each other's way.

**Contact person.** The Contact page shows a named person above the office details (since version 0.7): name, role, email and an optional phone. Edit them under **Site Management**, **Contact**, **Contact person**, then publish like any other change. Leave the phone empty to hide it. Leave the name empty to show only the office details. A new site shows the placeholder "Name to come" until you enter the real person.

**Contact details.** The email must be an address that can receive mail, and phone numbers must look like phone numbers (digits, spaces, hyphens and brackets, with an optional leading +). The footer and emails show a published change straight away.

**History**, beside each page heading, lists every earlier version of that page. You can **Preview** any version. **Restore** turns an old version of the whole page into a new draft, which you then publish.

Headline numbers cannot be typed in. They are calculated from approved field entries.

### Writing long text

Long text fields have a small editor like a word processor. Its buttons give you headings, bold, italic, bulleted and numbered lists, and links. The usual keyboard shortcuts work, such as Ctrl+B for bold.

- Press **Enter** once for a new line; the public page shows it as a line break. Leave a blank line for a new paragraph.
- Press **Tab** to move to the next field, and **Shift+Tab** to go back. The editor never keeps the keyboard.
- Only formatting is kept. HTML pasted or typed into the text (for example from a field worker's note) is removed, and links must start with http, https, mailto or tel. A picture in page text must come from this site.
- Text you do not touch is saved exactly as it was.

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

**Version 0.5:** the list has a search box for the title and a status filter. They work together, and the address in the browser keeps them, so you can share or reload the view. The list shows 25 newsletters a page.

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
- **Manage Staff** (admins, version 0.6), under "Assigned staff" on the details pop-up and on the project's page, opens a list of everyone with the Field staff role. Tick the people who should work on this project, untick the ones who should not, and select **Save**. Only people with the Field staff role are listed; add the role on the person's page under Users & Access first. Someone who was deactivated but is still assigned is listed as "(deactivated)" and stays until you untick them. Removing someone takes the project out of their field app at the next sync; entries they already recorded are kept. The same assignments can still be changed on each person's page.
- Admins can **Add**, **Edit**, and **Deactivate** or **Reactivate** a project or business. Add and Edit open in a pop-up. Deactivating keeps its history. To find a deactivated one again, open **Filters** and set Status to Deactivated.
- The list shows 50 rows at a time (Previous and Next at the bottom) and the start of each description; the full text is on the project's own page.
- A name with no Latin letters or digits still works: the web address name is made up automatically. If two projects would get the same web address, the form says so on the Name field.

## 11. University Board

The page has three tabs: **Applications to Review**, **Progress Reports to Accept** and **Problems**.

- Post open problems for student teams with **New Problem** on the Problems tab. The form opens in a pop-up, with the word-processor style editor for the description. Editing a problem works the same way. A problem can be Draft, Open or Closed.
- Teams apply through the public University Projects page. There are no student accounts.
- Reviewers score each application against the rubric. An editor or admin approves or declines.
- An approved team gets a private emailed link for submitting progress reports.
- Each milestone's funds are marked released only after its progress report is accepted. The **Release funds** button appears only then.
- Scores can be changed until a decision is made, then they are locked. Each score keeps the points its criterion was worth when it was given, so retiring or changing a criterion later does not change past totals.
- Applications for an archived problem leave the Applications to Review list. Lists show 50 rows at a time.
- If a problem's status or pillar has been deactivated, the problem can still be edited; the old value shows as "(deactivated)" and is kept unless you choose another.

## 12. Users & Access (admins)

Only admins create accounts. There is no self sign-up. The page has three tabs: **Users**, **Active Sign-ins** and **Roles & Permissions**.

The Users tab has two sections: admins, editors and viewers; and field staff. Each shows when the person last signed in.

To add a user:

1. Select **Invite User** in the section that fits. The form opens in a pop-up with a fitting role already chosen.
2. Enter the name and email. Check the roles. For field staff, check the app language and choose their assigned projects.
3. Leave **Send an invite** chosen and save. They get an email link, valid for 72 hours, to set their own password.

To set a temporary password yourself instead, choose **Set a password now** in the same form. The **Temporary password** box appears only then. The person must change that password at first sign-in. If you type a password and then go back to **Send an invite**, the password is thrown away.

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

- **Unlock.** An account that is locked after 5 wrong tries shows "Locked" with an **Unlock** button.
- **Trusted devices.** The page lists the browsers that skip the emailed code (browser, added, last used). **Remove** takes one away. Deactivating the person, changing their roles, setting or resetting their password, or ending their session removes all of them.

**Active Sign-ins** shows who is signed in. **Sign out** ends a session remotely and removes that person's trusted devices. If the session was in the SR&C app (a lost phone), the next time the phone has signal it clears the worker's history from the phone. Entries that had not uploaded are kept on the phone.

### Email templates

**Email templates** in the sidebar shows every email the system sends: sign-in code, invite, password reset, inquiry replies, the Donor Newsletter and the university emails. Each is shown as the person will see it, and as plain text, filled with made-up sample details. Looking at them sends nothing.

**Send test email to me** sends the chosen email, with the sample details, to your own address. Use it to check that email is working.

## 13. Manage Data (admins)

Manage Data covers records that have no screen of their own: organizations and partners (including partner logos and which partners show on the Home page), board members, documents, rubric criteria, provinces, countries and states, and the dropdown choices for inquiry types, types of support, giving ranges and document types.

- Each card says what the data is used for.
- Each has a list with search. Adding and editing open in a pop-up.
- Items are **archived**, not deleted. Use the Archived tab to restore one.
- A record that points at a value that has since been deactivated (a province, a staff member, a document type) shows it as "(deactivated)" and keeps it unless you pick something else. Deactivated values are not offered for new choices.
- If someone else saved the record after you opened it, your save is not written; you see their values beside yours and can save again.
- Documents must be real PDF files (a text file renamed to .pdf, a cut-off upload or a PDF with scripts in it is refused). Replacing a document's file deletes the old file. A document with a published date in the future is not public until that date.
- Dates must be real calendar dates, numbers must be plain digits, and latitude and longitude go together. Text over its limit is refused with the limit named, never cut.
- If a form is sent back with a problem, a photo you chose is not kept: choose the file again.

## 14. Audit Log (admins)

The Audit Log records who created, edited, archived, restored, published, erased or exported what, and when. Search it, or use **Filters** for user, table, action and period. The newest records show first, 50 at a time. More load as you scroll; without JavaScript, **Load more** shows the next 50 (older) records, and **Back to the newest records** returns to the top. Records that arrive while you scroll never repeat. Roles and projects are shown by name, and ending someone's session names whose it was. Entries cannot be edited or deleted by anyone, with one exception: erasing a contact rewrites the person's name in earlier entries about them (see **Archiving and erasing**). Sign-outs and failed sign-ins for unknown addresses are recorded too, never with the typed password.

## 15. Three common tasks, step by step

Each task is at most three clicks from the dashboard (publishing a page update has a fourth, the confirm step that lists what will go live).

### Publish an update to a page

1. Select **Site Management** in the sidebar.
2. Select the section and change the text.
3. Select **Publish** in the unsaved-changes bar.
4. Check the list on the confirm page and select **Publish** again.

### Approve a field entry

1. Select **Field Entries** in the sidebar.
2. Select a Pending entry and check it.
3. Select **Approve and publish**.

### Export the CRM to CSV (admins)

1. Select **Inquiries** in the sidebar.
2. Select **Export CSV**. A pop-up offers two choices, each with its number of contacts.
3. Select **Export all contacts**, or **Export this view** to keep the tab, search and filters you set first. The file downloads.
