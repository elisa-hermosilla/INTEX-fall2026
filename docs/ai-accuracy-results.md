# AI triage accuracy test

DRAFT – team to review

- **Date run:** 2026-12-01
- **AI mode:** claude
- **Model:** claude-haiku-5-5
- **Sample:** 32 realistic inquiries from the demo data (32 in the set; 0 AI failures; 0 not found in the database)
- **AI calls made by this run:** 32, estimated cost $0.0061
- **Method:** each inquiry was triaged by the same code the app uses when a form is submitted. The suggestion was compared with the classification a careful staff member would give, written down before the test in `src/db/seed-data/inquiries.js`.

## Accuracy by field

| Field | Correct | Accuracy |
| --- | --- | --- |
| Inquiry type | 32 of 32 | 100% |
| Pillar | 28 of 32 | 87.5% |
| Likely value | 18 of 32 | 56.3% |
| Spam flag | 31 of 32 | 96.9% |
| All four fields right | 17 of 32 | 53.1% |

Likely value is a judgement call (low, medium or high), so some disagreement there is expected. Staff see every suggestion and can change it; changes are logged and shown on the AI accuracy page in the admin site.

## Misses

| Inquiry | Field | Expected | AI suggested | AI reason |
| --- | --- | --- | --- | --- |
| Samuel Ortiz | Likely value | high | medium | A university capstone team offers student IT help for SR&C's small businesses (bookkeeping and inventory tools), which fits job creation more than education; Mele Tavake is the usual owner for university inquiries. |
| Lina Park | Likely value | high | medium | A water organization offering in-kind parts and expertise to train staff maintaining SR&C's wells matches the business type and basic needs pillar, with realistic but modest value; Alex Morgan is the usual owner for business inquiries. |
| Aaron Whitlock | Likely value | medium | low | Individual donor wants to give monthly toward school supplies in Honiara, matching the form's donor and education selections; Mele Tavake is the usual owner for donors. |
| Tomas Rivera | Likely value | high | medium | A commercial supplier offers in-kind baking equipment for SR&C's bakery business, which supports job creation, though shipping from Houston adds cost and logistics to weigh. |
| David Chen | Likely value | high | medium | A business offers 40 refurbished laptops plus a $5,000 grant for an education use, which fits the form's business type and education pillar; the usual owner for business inquiries is Alex Morgan. |
| Maria Gonzalez | Pillar | basic_needs | education | An individual family wants to give $750 for Christmas and asks what it would fund and about US tax deductibility; the form's education and basic needs pillars are both plausible, and education is listed first, so it is chosen here, while Mele Tavake is the usual owner for donors. |
| Maria Gonzalez | Likely value | medium | low | An individual family wants to give $750 for Christmas and asks what it would fund and about US tax deductibility; the form's education and basic needs pillars are both plausible, and education is listed first, so it is chosen here, while Mele Tavake is the usual owner for donors. |
| Olivia Bennett | Likely value | high | medium | A giving circle offering about $18,000 for a women-led enterprise matches the funder type and job creation pillar, and the form selections fit the message, so Alex Morgan as the usual funder owner takes it. |
| Karen Whitfield | Likely value | high | medium | Rotary club seeks a host partner for a water well project with a roughly $15,000 district grant, which matches SR&C's basic needs work and the form's funder selection; alex morgan is the usual owner for funders. |
| Thomas Reed | Likely value | low | medium | An experienced maths teacher offering online tutoring and teacher training fits SR&C's education work and the form selections; Mele Tavake is the usual owner for volunteer/mentor inquiries. |
| Michael Osei | Likely value | medium | low | Individual donor offering $1,500 toward supplies for widows and mothers, which fits basic needs; Mele Tavake is the usual owner for donors. |
| Chloe Dubois | Likely value | medium | low | Lakeside College business students propose a student marketing project to help a coconut oil press find overseas buyers, which relates to SR&C's small business and job creation work and matches the university type chosen on the form. |
| Daniel Hoffman | Pillar | education | basic_needs | Summit Solar offers in-kind solar equipment and engineering expertise for school buildings, which fits basic needs (energy) and the business type; the form's Education pillar is a weaker fit, and the offer is concrete but its scale is unstated. |
| Daniel Hoffman | Likely value | high | medium | Summit Solar offers in-kind solar equipment and engineering expertise for school buildings, which fits basic needs (energy) and the business type; the form's Education pillar is a weaker fit, and the offer is concrete but its scale is unstated. |
| George Whitaker | Likely value | high | medium | Individual donor considering a $10,000 gift for a village well, a basic needs project; usual owner for donors is Mele Tavake. |
| Isabel Moreno | Pillar | education | job_creation | The sender asks about paid job openings in the United States, which has nothing to do with SR&C's work in the Solomon Islands, and offers no funding, partnership, or support. |
| Isabel Moreno | Spam flag | false | true | The sender asks about paid job openings in the United States, which has nothing to do with SR&C's work in the Solomon Islands, and offers no funding, partnership, or support. |
| Henry Aldous | Pillar | job_creation | basic_needs | A shipping company offering free in-kind freight of up to two pallets per sailing for donated goods, which supports basic needs delivery; the form's Business type matches, and Alex Morgan is the usual owner. |
| Henry Aldous | Likely value | high | medium | A shipping company offering free in-kind freight of up to two pallets per sailing for donated goods, which supports basic needs delivery; the form's Business type matches, and Alex Morgan is the usual owner. |
