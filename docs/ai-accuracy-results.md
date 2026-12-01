# AI triage accuracy test

DRAFT – team to review

- **Date run:** 2026-12-01
- **AI mode:** claude
- **Model:** claude-haiku-5-5
- **Sample:** 32 realistic inquiries from the demo data (32 in the set; 0 AI failures; 0 not found in the database)
- **AI calls made by this run:** 32, estimated cost $0.0058
- **Method:** each inquiry was triaged by the same code the app uses when a form is submitted. The suggestion was compared with the classification a careful staff member would give, written down before the test in `src/db/seed-data/inquiries.js`.

## Accuracy by field

| Field | Correct | Accuracy |
| --- | --- | --- |
| Inquiry type | 32 of 32 | 100% |
| Pillar | 30 of 32 | 93.8% |
| Likely value | 19 of 32 | 59.4% |
| Spam flag | 31 of 32 | 96.9% |
| All four fields right | 18 of 32 | 56.3% |

Likely value is a judgement call (low, medium or high), so some disagreement there is expected. Staff see every suggestion and can change it; changes are logged and shown on the AI accuracy page in the admin site.

## Misses

| Inquiry | Field | Expected | AI suggested | AI reason |
| --- | --- | --- | --- | --- |
| Samuel Ortiz | Likely value | high | medium | A university capstone team offers free student help with bookkeeping and inventory tools for SR&C's small businesses, which fits job creation and matches the usual owner for university inquiries. |
| Lina Park | Likely value | high | medium | A water organization offering in-kind parts and expertise to train staff on maintaining SR&C's wells fits the business type and basic needs pillar, and the form selections match the message. |
| Aaron Whitlock | Likely value | medium | low | Individual donor wants to give monthly toward school supplies in Honiara, matching the chosen donor type and education pillar; usual owner for donors is Mele Tavake. |
| Tomas Rivera | Likely value | high | medium | A business offering in-kind donation of baking equipment to support SR&C's small bakery businesses, which fits job creation, though shipping logistics need to be arranged. |
| David Chen | Likely value | high | medium | A company offers 40 refurbished laptops plus a $5,000 grant for an education use, a realistic in-kind and funding partnership matching the business type chosen on the form. |
| Maria Gonzalez | Likely value | medium | low | An individual family offering a $750 Christmas gift asks what it would fund and about US tax deductibility, so it is a small donor inquiry; Mele Tavake is the usual owner for donors. |
| Olivia Bennett | Likely value | high | medium | A giving circle offering about $18,000 for a women-led enterprise, matching the form's funder type and job creation pillar; Alex Morgan is the usual owner for funders. |
| Karen Whitfield | Likely value | high | medium | Rotary club seeking a host partner for a water well project with about $15,000 grant funding, which matches the basic needs pillar and the form's funder selection; alex morgan is the usual funder owner. |
| Thomas Reed | Likely value | low | medium | An experienced maths teacher offers online tutoring and teacher training, matching the education pillar and the volunteer/mentor type, and Mele Tavake is the usual owner for that type. |
| Chloe Dubois | Likely value | medium | low | Lakeside College business students want a marketing project with a local coconut oil press, which fits the job creation pillar and the university type; the usual owner for universities is Mele Tavake. |
| Daniel Hoffman | Likely value | high | medium | Summit Solar offers in-kind solar equipment and engineering expertise for school buildings, which fits the education pillar; the form's business type and usual owner match, though the work also touches basic needs (power) and the offer is concrete but of unstated scale. |
| George Whitaker | Likely value | high | medium | Individual donor considering a $10,000 gift for a village well, a basic needs project; Mele Tavake is the usual owner for donors. |
| Isabel Moreno | Pillar | education | job_creation | The sender asks about paid job openings in the United States, which has nothing to do with SR&C's work in the Solomon Islands, so it is treated as spam. |
| Isabel Moreno | Spam flag | false | true | The sender asks about paid job openings in the United States, which has nothing to do with SR&C's work in the Solomon Islands, so it is treated as spam. |
| Henry Aldous | Pillar | job_creation | basic_needs | South Seas Shipping offers free in-kind shipping of up to two pallets per sailing, which supports basic needs delivery; the form's Business type fits and Alex Morgan is the usual owner. |
| Henry Aldous | Likely value | high | medium | South Seas Shipping offers free in-kind shipping of up to two pallets per sailing, which supports basic needs delivery; the form's Business type fits and Alex Morgan is the usual owner. |
