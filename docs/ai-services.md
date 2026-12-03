# AI services

**DRAFT – team to review**

December 1, 2026

Check against the finished build before publishing.

This document answers the client's four questions about AI: which service is used, what data it receives, what it costs each month, and what happens when it is unavailable.

## The service

| Item | Value |
| --- | --- |
| Service | Claude API, from Anthropic |
| Model | `claude-haiku-5-5`, a low-cost model. Set by `AI_MODEL`. |
| List price | $0.10 per million input tokens and $0.50 per million output tokens, as of November 2026. `[TBD: confirm current price]` |
| Account owner | `[TBD: SR&C-owned Claude Console account]` |
| Where the code is | `src/ai/` only. No other part of the app talks to an AI service. |

A token is a piece of a word. One page of text is roughly 500 tokens.

## The three features

A person approves everything before it reaches anyone outside SR&C.

| Feature | What the AI does | The human step |
| --- | --- | --- |
| Inquiry triage | Suggests the inquiry type, the main pillar, the likely value, whether it is spam, and an owner. | Staff accept or change each suggestion. Changes are recorded to measure accuracy. |
| Draft reply | Writes a first reply to an inquiry. | Staff edit it and select Send. Nothing is sent automatically. |
| Donor newsletter | Writes the text of an update around figures the database calculated. | Staff edit, approve, send a test, then confirm the send. |

One exception to "suggest only": when triage flags an inquiry as spam, the flag takes effect at once so that staff are not emailed about junk and no auto-reply is sent. Staff can clear the flag, and that counts as an override.

## What data each feature sends

| Feature | Sent to the AI | Never sent |
| --- | --- | --- |
| Inquiry triage | The message text. The form selections: type, pillars, support offered, giving range. The organization name and academic program. The list of staff who can own inquiries: first and last name and number of open inquiries. | The sender's name, email and phone. |
| Draft reply | The sender's first name. The inquiry type and pillars. The message text. The name of the staff member replying. | The sender's last name, email and phone. |
| Donor newsletter | The period. The figures as labels only, for example "F1 = people served, Education". Approved stories for the period with every person's name removed. | The figure values. Names of community members. |

Rules that apply to all three:

- **No beneficiary personal information is sent.** The table of people in entries (`field.entry_person`) is never read by the AI code.
- **No photos are sent.**
- A message typed by a member of the public can contain anything they chose to write, including personal details. That text is sent as written.
- In a donor newsletter the AI never sees or writes a number. It writes placeholders such as `{{F1}}`. The app puts in the real numbers afterwards. If the AI writes a raw number anyway, the editor highlights it with a warning.

`[TBD: confirm Anthropic's data retention and training terms for the account type SR&C uses, and add them here]`

## Monthly cost

Every call is logged in `core.ai_call_log` with its token counts and an estimated cost. Use that table for real figures once the system is in use.

Estimate, assuming 200 inquiries and 4 donor newsletters a month. The token counts are assumptions, not measurements. `[TBD: replace with averages from core.ai_call_log]`

| Feature | Calls | Input tokens each | Output tokens each | Input total | Output total |
| --- | --- | --- | --- | --- | --- |
| Triage | 200 | 900 | 300 | 180,000 | 60,000 |
| Draft reply | 200 | 500 | 400 | 100,000 | 80,000 |
| Donor newsletter | 4 | 2,000 | 1,200 | 8,000 | 4,800 |
| **Total** | | | | **288,000** | **144,800** |

- Input: 288,000 ÷ 1,000,000 × $0.10 = $0.03
- Output: 144,800 ÷ 1,000,000 × $0.50 = $0.07
- **Total: about $0.10 a month.**

Even at ten times this volume the cost is about $1 a month. Budget $5 a month to leave room for retries and growth.

## When the service is unavailable

The app never waits on the AI and never fails because of it. Calls time out after 30 seconds with one retry.

| Feature | What staff see | What to do |
| --- | --- | --- |
| Inquiry triage | The inquiry is saved as normal and shows **Not triaged** with a **Retry** button. The inquiry stays Unassigned, like every new inquiry since version 0.6; the Assign pop-up then offers the usual owner for that inquiry type. The app retries by itself up to 3 times, 10 minutes apart, and the sender's auto-reply is sent once whatever the AI does. When the contact already has an owner, the triage records that owner in place of the AI's pick (version 0.7): the current owner takes precedence. | Triage by hand, or select Retry later. |
| Draft reply | No draft appears. | Write the reply. |
| Donor newsletter | The update is created with its figures table and an empty text area. | Write the text. |

The submitter's confirmation page and auto-reply are not affected.

## Turning AI off

Set `AI_MODE=mock` and restart the app. The mock mode gives simple keyword-based suggestions with no network calls and no cost. It exists for demonstrations and testing. `[TBD: decide whether SR&C wants a fully "off" mode that hides the AI cards]`

## Where calls are logged

`core.ai_call_log` records, for every call: the feature, the model, input and output tokens, estimated cost, status (`ok`, `error` or `timeout`), any error message, how long it took, and who triggered it. Admins can view it in the admin site at `/admin/data/ai-calls`.

Staff decisions on triage are in `crm.ai_triage`: what the AI suggested and what staff finally chose. The admin page that compared the two was removed in version 0.2, along with its view; query `crm.ai_triage` directly to compare them.

## Accuracy test

The brief asks for a test on at least 30 real or realistic inquiries.

- The sample is the demo inquiries in `src/db/seed-data/inquiries.js`. Each has the classification a careful staff member would give.
- Run `npm run ai:accuracy`. It triages each sample inquiry and compares the result with the expected answer.
- Results are written to `docs/ai-accuracy-results.md`.

`[TBD: paste summary: number of inquiries, and percent correct for type, pillar, likely value and spam]`
