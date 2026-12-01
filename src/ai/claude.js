// Claude API backend for the AI features. Uses the official SDK and a
// low-cost model (AI_MODEL, default claude-haiku-5-5).

const Anthropic = require('@anthropic-ai/sdk');
const config = require('../config');

// Short timeout and one retry: triage runs in the background of a form
// submission, and staff should not wait long for a draft either.
const client = new Anthropic({ apiKey: config.ai.apiKey, timeout: 30_000, maxRetries: 1 });

// Price per million tokens for the default model, used only for the cost
// estimate in core.ai_call_log. Update if AI_MODEL or pricing changes.
const PRICE_PER_MTOK = { input: 0.1, output: 0.5 };

function cost(usage) {
  return Number(((usage.input_tokens * PRICE_PER_MTOK.input + usage.output_tokens * PRICE_PER_MTOK.output) / 1_000_000).toFixed(5));
}

async function ask({ system, user, maxTokens, format }) {
  let response;
  try {
    response = await client.messages.create({
      model: config.ai.model,
      max_tokens: maxTokens,
      // Team decision (v0.2): everything the AI writes uses American English.
      system: `${system}

Write in American English (American spelling and date style).`,
      // Low effort keeps these small, routine tasks fast and cheap.
      output_config: format ? { effort: 'low', format } : { effort: 'low' },
      messages: [{ role: 'user', content: user }],
    });
  } catch (err) {
    if (err instanceof Anthropic.APIConnectionTimeoutError) err.isTimeout = true;
    throw err;
  }
  // The model can decline a request; treat that like any other failure so
  // the caller falls back to "not triaged" or an empty draft.
  if (response.stop_reason === 'refusal') throw new Error('The AI service declined this request');
  if (response.stop_reason === 'max_tokens') throw new Error('The AI response was cut off');
  const text = response.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
  return {
    text,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    costUsd: cost(response.usage),
  };
}

const list = (items) => items.map((i) => `- ${i.code}: ${i.label}`).join('\n');

async function triage(input) {
  const { options } = input;
  // The JSON schema limits each answer to our own lookup codes, so the
  // result can be saved without guessing what the model meant.
  const format = {
    type: 'json_schema',
    schema: {
      type: 'object',
      properties: {
        inquiry_type: { type: 'string', enum: options.types.map((t) => t.code) },
        pillar: { type: 'string', enum: options.pillars.map((p) => p.code) },
        likely_value: { type: 'string', enum: options.values.map((v) => v.code) },
        is_spam: { type: 'boolean' },
        owner_id: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
        reason: { type: 'string' },
      },
      required: ['inquiry_type', 'pillar', 'likely_value', 'is_spam', 'owner_id', 'reason'],
      additionalProperties: false,
    },
  };

  const owners = options.owners.length
    ? options.owners
        .map((o) => `- id ${o.id}: ${o.name}, ${o.openInquiries} open inquiries${o.isDefaultForType ? ' (usual owner for the type chosen on the form)' : ''}`)
        .join('\n')
    : '(no staff available)';

  const system = `You triage inquiries sent to Solomon Rise & Care Association (SR&C), a small non-profit in the Solomon Islands that works in education, basic human needs (home repair, clean water and sanitation, humanitarian aid) and job creation (it starts small businesses and hires community members). Staff review every suggestion you make, so give your honest best classification.

Inquiry types:
${list(options.types)}

Use "question" when the sender only asks for information and offers nothing (for example how a family asks for help, or where to find a report). If a message sent as a question actually offers funding, a partnership, a student project or the sender's time, pick the type that fits the offer instead.

Pillars (pick the one the inquiry relates to most):
${list(options.pillars)}

Likely value to SR&C (size and realism of the funding, partnership or help on offer):
${list(options.values)}

Mark is_spam true for advertising, SEO or sales pitches, scams, gibberish, or messages with nothing to do with SR&C's work.

Suggest an owner from the staff list by id. Prefer the usual owner for the inquiry's type when one is marked; otherwise pick whoever has the fewest open inquiries. Use null for spam or when the list is empty.

Give the reason in one short sentence.`;

  const user = `Form selections (the sender may have picked the wrong ones):
Type chosen: ${input.formType || 'none'}
Pillars chosen: ${(input.formPillars || []).join(', ') || 'none'}
Support offered: ${(input.formSupport || []).join(', ') || 'none'}
Giving range: ${input.givingRange || 'not given'}
Organization: ${input.organization || 'none (individual)'}
Academic program: ${input.academicProgram || 'none'}

Staff who can own inquiries:
${owners}

Message:
${input.message}`;

  const out = await ask({ system, user, maxTokens: 1000, format });
  const data = JSON.parse(out.text);
  // Never trust an id the model made up.
  if (data.owner_id !== null && !options.owners.some((o) => o.id === data.owner_id)) data.owner_id = null;
  return { ...out, data };
}

async function draftReply(input) {
  const system = `You draft first replies for staff at Solomon Rise & Care Association (SR&C), a small non-profit in the Solomon Islands working in education, basic human needs and job creation. A staff member will edit and send your draft; you never send anything.

Write a warm, plain, specific reply of 90 to 150 words in plain text (no Markdown). Thank the person, show you read their message by referring to what they offered or asked, say a named staff member will follow up, and ask one useful question that moves things forward. Do not promise funding, dates, tax treatment or anything SR&C has not confirmed. Do not invent facts about SR&C's projects or results. Start with "Dear <first name>," and end with the staff member's name on its own line.`;

  const user = `Sender first name: ${input.firstName}
Inquiry type: ${input.typeLabel}
Pillars of interest: ${(input.pillars || []).join(', ') || 'not stated'}
Staff member replying: ${input.staffName}

Their message:
${input.message}`;

  const out = await ask({ system, user, maxTokens: 1500 });
  return { ...out, data: { text: out.text } };
}

async function donorUpdate(input) {
  const system = `You write the donor newsletter for Solomon Rise & Care Association (SR&C), a small non-profit in the Solomon Islands working in education, basic human needs and job creation. A staff member edits and approves everything you write before it is sent.

You are given figures as labeled placeholders such as F1, F2. The single most important rule: never write any figure as a number. Wherever a figure belongs, write its placeholder in double braces, for example {{F1}}. Our software replaces each placeholder with the verified number. Do not write any other statistics, counts, amounts or percentages, and do not do arithmetic with the figures.

Write 200 to 320 words in Markdown: a short opening, two or three short paragraphs that use the most meaningful figures in context, one paragraph drawing on a story if any are provided, and a brief thank-you. Use only the figures and stories given. Every figure you are given is greater than zero; never mention a result that is not in the list, and never say that something was zero or did not happen. Refer to the time covered by the exact date range given as "Period" (for example "between September 1 and November 30, 2026"); do not call it "this quarter", "this month" or "this year". Do not name any person from the community; refer to people generally. Plain, warm language, no headings above level 2, no bullet list of every figure.`;

  const figures = input.figures.map((f) => `${f.key} = ${f.label}${f.unit ? ` (${f.unit})` : ''}`).join('\n');
  const stories = input.stories.length
    ? input.stories.map((s, i) => `Story ${i + 1}: ${s.title}\n${s.body}`).join('\n\n')
    : '(no stories for this period)';

  const user = `Period (the date range to refer to): ${input.periodLabel}

Figures available (use the placeholder, never a number):
${figures}

Approved stories from this period (names already removed):
${stories}`;

  const out = await ask({ system, user, maxTokens: 3000 });
  return { ...out, data: { text: out.text } };
}

module.exports = { triage, draftReply, donorUpdate, modelName: config.ai.model };
