# AI disclosure statement

**DRAFT – team to review**

December 1, 2026

INTEX Fall 2026, Solomon Rise & Care Association project. Team members: Jared, Devin, Danny and Elisa. `[TBD: team to complete and correct every section; only the team knows exactly who did what]`

This statement explains what we used AI for and what we did ourselves. We are responsible for everything we submit.

## What we used AI for

### Building the application

We used Claude Code (Anthropic's coding tool, running Claude models) to write the first draft of the application overnight on November 30 to December 1, 2026. It worked from documents the team wrote first: the client brief, our build decisions, our requirements, our database design and our page mock-ups.

In that session the AI wrote the first draft of:

- the application code: the Express server, page templates, styles, the offline field app and its sync, sign-in and roles, and the admin screens
- two database migrations on top of our SQL script, and the demo data seed script
- automated tests, including the airplane-mode field app test
- placeholder logo and icon files (the real logo is the team's own design) `[TBD: confirm]`
- the draft handoff documents in `docs/`, including this one

`[TBD: list what was changed, rewritten or removed by the team after the first draft]`

### Planning and design

`[TBD: describe any AI use in planning. For example: meeting notes were summarized by an AI note-taker; AI helped discuss database design choices and produced the generated ERD, SQL script and database documentation from the team's decisions; AI helped draft the list of features for the problem/solution matrix; AI helped produce digital mock-ups from hand-drawn wireframes. Keep only what is true.]`

### AI features inside the product

The product itself uses the Claude API for three features: inquiry triage, draft replies and donor newsletters. These are described in `docs/ai-services.md`. A person reviews every output.

### Other uses

`[TBD: any other AI use, for example in the presentation, the service project pitch, or the IS 404 documentation]`

## What we did ourselves

`[TBD: team to complete and correct. A starting list:]`

- Read the client brief and worked back from the requested solutions to the underlying problems (the problem/solution matrix).
- Wrote the personas, the MoSCoW prioritization and the OKRs.
- Made the database design decisions chunk by chunk, reviewed the ERD and decided the changes in the review round.
- Drew the wireframes by hand and chose the designs for the mock-ups, the color scheme and the fonts.
- Wrote the build decisions file that set how every feature should behave, including the choices that changed the client's requirements (conflicts resolved by reviewers, no online payments, email-based MFA).
- Designed the logo and brand.
- Built the AWS infrastructure: VPC, Elastic Beanstalk, load balancer, RDS, DNS and HTTPS.
- Ran Scrum: the Trello board, burndown, time tracking and the daily FigJam sections.
- Reviewed and tested the generated code. `[TBD: describe what was tested and how, and what was fixed]`
- Normalised the data to 3NF step by step in the spreadsheet. `[TBD: confirm how this was done]`
- Prepared and gave the presentation.

## How we checked the AI's work

`[TBD: team to complete. For example:]`

- We read the code and can explain how each part works.
- We ran the app and walked through each workflow on a phone and a desktop.
- We ran the airplane-mode test and the manual test scripts in `docs/field-app-guide.md`.
- We tested bad input and edge cases on each form.
- We measured AI triage accuracy on 30 or more sample inquiries (`docs/ai-accuracy-results.md`).

## Known limits of AI-written parts

- The Solomon Islands Pijin text in the field app was drafted by AI without a native speaker. It must be reviewed by a Pijin speaker before use.
- The privacy policy is a draft and needs legal review.
- Cost figures in `docs/running-costs.md` are estimates that we must confirm.
- `[TBD: anything else the team found]`
