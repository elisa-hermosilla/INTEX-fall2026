// The only module that talks to an AI service. AI_MODE picks the backend:
//   mock   - built-in fake answers, so every AI feature can be demoed offline
//   claude - the Claude API (see claude.js)
//
// Rules this module enforces for the whole app:
//   - Every call is written to core.ai_call_log (feature, model, tokens, cost,
//     status), which is the evidence for monthly cost and outage reporting.
//   - A failed call never throws. Callers get { ok: false } and carry on, so
//     an AI outage cannot stop an inquiry being saved.
//   - Callers must not pass beneficiary personal information or photos. The
//     functions below only accept the specific fields they need.

const config = require('../config');
const knex = require('../db/knex');

const backend = config.ai.mode === 'claude' ? require('./claude') : require('./mock');

async function run(feature, triggeredBy, work) {
  const started = Date.now();
  let record = { feature, model: backend.modelName, triggered_by: triggeredBy || null };
  let result;
  try {
    const out = await work();
    record = {
      ...record,
      status: 'ok',
      input_tokens: out.inputTokens,
      output_tokens: out.outputTokens,
      est_cost_usd: out.costUsd,
    };
    result = { ok: true, data: out.data };
  } catch (err) {
    console.error(`AI ${feature} failed: ${err.message}`);
    record = { ...record, status: err.isTimeout ? 'timeout' : 'error', error_message: String(err.message).slice(0, 1000) };
    result = { ok: false, error: err.message };
  }
  record.latency_ms = Date.now() - started;
  try {
    const [row] = await knex('ai_call_log').insert(record).returning('id');
    result.callId = row.id;
  } catch (err) {
    console.error(`Could not write ai_call_log: ${err.message}`);
    result.callId = null;
  }
  return result;
}

/**
 * Classifies one inquiry.
 * input: { message, formType, organization, academicProgram, givingRange,
 *          formPillars[], formSupport[],
 *          options: { types[{code,label}], pillars[{code,label}], values[{code,label}],
 *                     owners[{id,name,openInquiries,isDefaultForType}] } }
 * data:  { inquiry_type, pillar, likely_value, is_spam, owner_id, reason }
 */
function triage(input, triggeredBy) {
  return run('triage', triggeredBy, () => backend.triage(input));
}

/**
 * Drafts a first reply for staff to edit. Nothing is sent by this module.
 * input: { firstName, typeLabel, pillars[], message, staffName }
 * data:  { text }
 */
function draftReply(input, triggeredBy) {
  return run('reply_draft', triggeredBy, () => backend.draftReply(input));
}

/**
 * Writes a donor update from pre-calculated figures. The AI sees figures as
 * labeled placeholders and must refer to them as {{F1}}, {{F2}} ... so every
 * number in the final text is put in by our code, never by the model.
 * input: { periodLabel, figures[{key,label,value,unit}], stories[{title,body}] }
 *        Story text must already have people's names removed.
 * data:  { text }
 */
function donorUpdate(input, triggeredBy) {
  return run('donor_update', triggeredBy, () => backend.donorUpdate(input));
}

module.exports = { triage, draftReply, donorUpdate, mode: config.ai.mode, modelName: backend.modelName };
