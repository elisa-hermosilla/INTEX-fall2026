# Build vs. buy

**DRAFT – team to review**

December 1, 2026

The brief asks us to compare building, configuring an existing tool, and buying one, for three parts of the system: the CRM, site management and email. This document gives the comparison and a recommendation for each.

Product prices change often. Every price here is marked `[TBD: confirm current price]` and must be checked before the presentation.

## What matters for SR&C

- **Small staff.** A handful of people in the US run everything. They have no developer.
- **Low bandwidth.** Pages used in the Solomon Islands must stay under 1 MB and work on slow connections.
- **Results come from data.** Public numbers must be calculated from approved field entries, not typed into a page.
- **Consent rules.** A photo or story may appear only while every person in it has agreed. Withdrawal must take effect at once.
- **Low running cost** and accounts SR&C owns.

## 1. CRM

SR&C asked for a "lite CRM": contacts, inquiries, notes, an owner, five statuses, filters, CSV export, an overdue flag and AI triage.

| | Build (what we did) | Configure an existing tool | Buy a managed CRM |
| --- | --- | --- | --- |
| Examples | The CRM in this app | An open-source CRM that SR&C hosts, for example CiviCRM or SuiteCRM | A hosted CRM, for example HubSpot, or Salesforce Nonprofit Cloud |
| Cost | No license fee. Shares the app's hosting. | No license fee, but its own server and upkeep. | Free or donated tiers exist for small non-profits. Paid tiers per user per month. `[TBD: confirm current price]` |
| Maintainability | SR&C depends on whoever maintains this code. | Upgrades and security patches are SR&C's job. Needs technical help. | The vendor maintains it. Least work for SR&C. |
| Fit | Exactly the five statuses, the 5-business-day flag, and one sign-in for the CRM, review and site. The inquiry form feeds it directly. | Powerful but heavy. Far more features than a lite CRM needs. | Strong on donor tracking, email campaigns and reporting. Needs an integration so the website form creates records, and staff sign in to a second system. |

**Recommendation: build, for now.** The need is small, the form and the CRM live in one place, and there is nothing extra to pay or sign in to.

**Honest note.** A hosted CRM with a non-profit plan would have been a reasonable choice, and it becomes the better one if SR&C starts taking online donations, running fundraising campaigns or tracking giving history. The CSV export exists so SR&C can move its contacts to such a tool without losing anything. `[TBD: team to confirm which products and plans were actually compared]`

## 2. Site management

SR&C asked that staff edit pages, results, business profiles and stories without a developer, with drafts, publishing and version history.

| | Build (what we did) | Configure an existing tool | Buy a managed site builder |
| --- | --- | --- | --- |
| Examples | Site management in this app | WordPress on SR&C's hosting, or a headless CMS | Squarespace, Wix or WordPress.com |
| Cost | No license fee. Shares the app's hosting. | No license fee. Hosting and upkeep. | A monthly plan. `[TBD: confirm current price]` |
| Maintainability | Depends on whoever maintains this code. Small and simple by design. | WordPress needs regular core and plugin updates. Unpatched plugins are a common security problem. | The vendor maintains it. Easiest for staff. |
| Fit | Numbers and the impact map are calculated from approved entries. Photos are checked for consent on every request. Pages are built to stay under 1 MB. | Possible with custom plugins that read our database. That custom work is the hard part, and it would still need maintaining. | Best editing experience and design. But results would be typed in by hand, which the brief rules out, and consent rules could not be enforced. Pages are often heavier than 1 MB. |

**Recommendation: build.** This is the clearest of the three. The two requirements that matter most, results from data and consent on every photo, cannot be met by an off-the-shelf site builder without custom integration work that is larger than the editor we built.

**Honest note.** The editor we built is plain: text fields, a simple word-processor-style editor for long text, and a preview of each section. A commercial builder gives staff far more design freedom. If SR&C later wants campaign landing pages or a blog, a separate hosted site for those, linking to this one for results, is a sensible addition.

## 3. Email

Two kinds of email are involved.

**Transactional email:** sign-in codes, invites, auto-replies and owner notifications. These must arrive within seconds and come from SR&C's domain.

**Bulk email:** donor newsletters to newsletter subscribers.

| | Build | Configure an existing service (what we did) | Buy a marketing email platform |
| --- | --- | --- | --- |
| Examples | Run our own mail server | Amazon SES, called through one small module in the app | Mailchimp, Brevo or Constant Contact |
| Cost | Server and a lot of time | Pay per email, a fraction of a cent each. `[TBD: confirm current price]` | Free or low-cost tiers for small lists, then by list size. `[TBD: confirm current price]` |
| Maintainability | Poor. Keeping mail out of spam folders is specialist work. | Low. AWS runs the service. SR&C maintains SPF, DKIM and DMARC records. | Low. The vendor handles sending, unsubscribes and bounce handling. |
| Fit | Not sensible for a small organization. | Good for transactional email. Already inside the AWS account. Donor newsletters work because the figures come straight from our data. | Better for newsletters: templates, scheduling, open rates, automatic bounce and complaint handling. Would need subscriber lists kept in step with the CRM. |

**Recommendation: configure Amazon SES** for all email. Never build a mail server.

**Honest note.** For donor newsletters, a marketing platform does more than we built: designed templates, open and click reports, and automatic handling of bounces and complaints. Our version sends plain updates with a one-click unsubscribe link. If the subscriber list grows beyond a few hundred, or SR&C wants designed newsletters, moving bulk email to a marketing platform is the right step. Transactional email should stay on SES. `[TBD: confirm bounce and complaint handling for SES before launch]`

## Summary

| Part | Recommendation | Reconsider when |
| --- | --- | --- |
| CRM | Build (lite CRM in this app) | SR&C takes online donations or runs fundraising campaigns |
| Site management | Build | SR&C wants marketing pages or a blog beyond the core site |
| Email | Configure Amazon SES | The newsletter list passes a few hundred subscribers |
