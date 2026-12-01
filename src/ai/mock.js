// Mock AI backend (AI_MODE=mock). Returns realistic answers from simple
// keyword rules so every AI feature can be built, tested and demoed with no
// API key and no network. Token counts and cost are reported as zero.

const has = (text, words) => words.some((w) => text.includes(w));

function pick(options, code) {
  return options.some((o) => o.code === code) ? code : options[0] && options[0].code;
}

async function triage(input) {
  const text = `${input.message} ${input.organization || ''}`.toLowerCase();
  const { options } = input;

  const isSpam = has(text, ['seo', 'backlink', 'crypto', 'casino', 'buy now', 'click here', 'guaranteed ranking', 'loan offer', 'viagra']);

  // Start from what the sender chose on the form (a lookup code such as
  // "donor" or "question"), then let clear keywords override it.
  let type = input.formTypeCode || 'other';
  if (has(text, ['student', 'capstone', 'semester', 'professor', 'university', 'class project'])) type = 'university';
  else if (has(text, ['foundation', 'grant', 'proposal', 'rfp', 'funding cycle'])) type = 'funder';
  else if (has(text, ['volunteer', 'mentor', 'my time'])) type = 'volunteer_mentor';
  else if (has(text, ['our company', 'partnership', 'supplier', 'in-kind', 'our business'])) type = 'business';
  else if (has(text, ['donate', 'donation', 'give monthly', 'gift'])) type = 'donor';

  let pillar = 'education';
  if (has(text, ['water', 'well', 'shelter', 'housing', 'sanitation', 'widow'])) pillar = 'basic_needs';
  else if (has(text, ['business', 'job', 'employ', 'bookkeeping', 'income', 'entrepreneur'])) pillar = 'job_creation';
  else if (has(text, ['school', 'teach', 'student', 'training', 'literacy', 'scholarship'])) pillar = 'education';

  let value = 'medium';
  if (has(text, ['$10,000', '$25,000', '$50,000', 'major gift', 'multi-year', 'foundation', 'grant'])) value = 'high';
  else if (has(text, ['small', 'a few hours', 'just wanted', 'curious'])) value = 'low';
  if (isSpam) value = 'low';

  // Usual owner for the type first, otherwise whoever has the lightest load.
  const owners = [...options.owners].sort((a, b) => Number(b.isDefaultForType) - Number(a.isDefaultForType) || a.openInquiries - b.openInquiries);
  const owner = isSpam || owners.length === 0 ? null : owners[0].id;

  return {
    data: {
      inquiry_type: pick(options.types, type),
      pillar: pick(options.pillars, pillar),
      likely_value: pick(options.values, value),
      is_spam: isSpam,
      owner_id: owner,
      reason: isSpam ? 'Looks like an unrelated sales message (mock triage).' : 'Classified from keywords in the message (mock triage).',
    },
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  };
}

async function draftReply(input) {
  const pillars = (input.pillars || []).join(' and ').toLowerCase();
  const text = `Dear ${input.firstName},

Thank you for getting in touch with Solomon Rise & Care Association${pillars ? ` about our ${pillars} work` : ''}. We read your message carefully and are grateful you took the time to write.

I will be your contact at SR&C and would like to understand how we can best work together. Could you tell me a little more about what you have in mind and the timing that would suit you?

I look forward to hearing from you.

${input.staffName}
Solomon Rise & Care Association`;
  return { data: { text }, inputTokens: 0, outputTokens: 0, costUsd: 0 };
}

async function donorUpdate(input) {
  const key = (needle) => {
    const f = input.figures.find((fig) => fig.label.toLowerCase().includes(needle));
    return f ? `{{${f.key}}}` : null;
  };
  const people = key('people served');
  const visits = key('visits');
  const employed = key('employed');
  const businesses = key('businesses');
  const story = input.stories[0];

  const parts = [
    `## What your support made possible: ${input.periodLabel}`,
    // Refers to the chosen date range, never "this quarter" (team decision, v0.2).
    `Thank you for standing with communities in the Solomon Islands. Here is what field staff recorded, and a reviewer approved, for ${input.periodLabel}.`,
    people ? `Together we served ${people} people across our education, basic human needs and job creation work.` : null,
    visits ? `Our team made ${visits} field visits to check on projects and listen to the people they serve.` : null,
    businesses && employed ? `SR&C's ${businesses} businesses now employ ${employed} community members, who are learning to hold a job before running a business of their own.` : null,
    story ? `One story stayed with us: "${story.title}". ${story.body.split(/(?<=[.!?])\s/).slice(0, 2).join(' ')}` : null,
    'None of this happens without you. Thank you.',
  ];
  return { data: { text: parts.filter(Boolean).join('\n\n') }, inputTokens: 0, outputTokens: 0, costUsd: 0 };
}

module.exports = { triage, draftReply, donorUpdate, modelName: 'mock' };
