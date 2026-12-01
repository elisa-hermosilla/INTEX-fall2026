// AI accuracy test for inquiry triage (client requirement: test on at least
// 30 real or realistic inquiries and report the results).
//
// The demo seed holds 34 realistic inquiries, each with the classification a
// careful staff member would give ("expect" in src/db/seed-data/inquiries.js).
// This script runs the app's own triage on each one and compares.
//
// It uses the same code path as a real submission (inquiries.runTriage), so
// suggestions are saved in crm.ai_triage and calls are logged in
// core.ai_call_log. An inquiry whose suggestion staff have already accepted
// or changed is not re-run (that would wipe their decision); its saved
// suggestion is scored instead.
//
// Usage: npm run ai:accuracy
// Writes docs/ai-accuracy-results.md.

const fs = require('node:fs');
const path = require('node:path');
const knex = require('../src/db/knex');
const ai = require('../src/ai');
const inquiries = require('../src/services/inquiries');
// Only inquiries that carry an expected answer are scored (a few seed
// inquiries have none because no pillar clearly applies).
const SAMPLES = require('../src/db/seed-data/inquiries').filter((sample) => sample.expect);

const CONCURRENCY = 3; // a few at a time: gentle on the AI service and the database pool
const OUT = path.join(__dirname, '..', 'docs', 'ai-accuracy-results.md');
const FIELDS = [
  ['type', 'Inquiry type'],
  ['pillar', 'Pillar'],
  ['value', 'Likely value'],
  ['spam', 'Spam flag'],
];

async function codes(table) {
  const rows = await knex(table).select('id', 'code');
  return Object.fromEntries(rows.map((r) => [r.id, r.code]));
}

// Runs the jobs with at most `limit` in flight.
async function pool(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await work(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function main() {
  const [typeCode, pillarCode, valueCode] = await Promise.all([codes('inquiry_type'), codes('pillar'), codes('likely_value')]);
  const started = Date.now();

  const rows = await pool(SAMPLES, CONCURRENCY, async (sample) => {
    const name = `${sample.first} ${sample.last}`;
    // The seeded inquiry: this contact's inquiry with this exact message.
    const inquiry = await knex('inquiry as i').join('contact as c', 'c.id', 'i.contact_id').whereRaw('lower(c.email) = ?', [sample.email.toLowerCase()]).andWhere('i.message', sample.message).first('i.id');
    if (!inquiry) return { name, missing: true };

    let triage = await knex('ai_triage').where({ inquiry_id: inquiry.id }).first();
    if (!triage || triage.decision === 'pending') {
      const fresh = await inquiries.runTriage(inquiry.id);
      if (!fresh) return { name, inquiryId: inquiry.id, failed: true };
      triage = fresh;
    }
    const got = {
      type: typeCode[triage.suggested_inquiry_type_id] || null,
      pillar: pillarCode[triage.suggested_pillar_id] || null,
      value: valueCode[triage.suggested_likely_value_id] || null,
      spam: Boolean(triage.suggested_is_spam),
    };
    const correct = {};
    for (const [field] of FIELDS) correct[field] = got[field] === sample.expect[field];
    return { name, inquiryId: inquiry.id, expect: sample.expect, got, correct, reason: triage.reason || '' };
  });

  const scored = rows.filter((r) => r.correct);
  const missing = rows.filter((r) => r.missing);
  const failed = rows.filter((r) => r.failed);

  console.table(scored.map((r) => ({ inquiry: r.name, type: r.correct.type ? 'ok' : `${r.got.type} (want ${r.expect.type})`, pillar: r.correct.pillar ? 'ok' : `${r.got.pillar} (want ${r.expect.pillar})`, value: r.correct.value ? 'ok' : `${r.got.value} (want ${r.expect.value})`, spam: r.correct.spam ? 'ok' : `${r.got.spam} (want ${r.expect.spam})` })));

  const summary = FIELDS.map(([field, label]) => {
    const right = scored.filter((r) => r.correct[field]).length;
    return { field, label, right, total: scored.length, pct: scored.length ? Math.round((right / scored.length) * 1000) / 10 : 0 };
  });
  const allRight = scored.filter((r) => FIELDS.every(([f]) => r.correct[f])).length;
  console.log(`\nSample: ${scored.length} inquiries scored, ${failed.length} AI failures, ${missing.length} not found in the database.`);
  summary.forEach((s) => console.log(`  ${s.label.padEnd(14)} ${s.right}/${s.total}  ${s.pct}%`));
  console.log(`  ${'All four right'.padEnd(14)} ${allRight}/${scored.length}`);

  const cost = await knex('ai_call_log').where({ feature: 'triage' }).andWhere('created_at', '>=', new Date(started)).sum('est_cost_usd as cost').count('* as calls').first();

  // ---- the report file
  const lines = [];
  lines.push('# AI triage accuracy test', '');
  lines.push('DRAFT – team to review', '');
  lines.push(`- **Date run:** ${new Date().toISOString().slice(0, 10)}`);
  lines.push(`- **AI mode:** ${ai.mode}${ai.mode === 'mock' ? ' (built-in keyword rules, not a real AI service)' : ''}`);
  lines.push(`- **Model:** ${ai.modelName}`);
  lines.push(`- **Sample:** ${scored.length} realistic inquiries from the demo data (${SAMPLES.length} in the set; ${failed.length} AI failures; ${missing.length} not found in the database)`);
  lines.push(`- **AI calls made by this run:** ${cost.calls}, estimated cost $${Number(cost.cost || 0).toFixed(4)}`);
  lines.push('- **Method:** each inquiry was triaged by the same code the app uses when a form is submitted. The suggestion was compared with the classification a careful staff member would give, written down before the test in `src/db/seed-data/inquiries.js`.', '');
  lines.push('## Accuracy by field', '');
  lines.push('| Field | Correct | Accuracy |', '| --- | --- | --- |');
  summary.forEach((s) => lines.push(`| ${s.label} | ${s.right} of ${s.total} | ${s.pct}% |`));
  lines.push(`| All four fields right | ${allRight} of ${scored.length} | ${scored.length ? Math.round((allRight / scored.length) * 1000) / 10 : 0}% |`, '');
  lines.push('Likely value is a judgment call (low, medium or high), so some disagreement there is expected. Staff see every suggestion and can change it; changes are logged with each inquiry (crm.ai_triage).', '');

  const misses = scored.filter((r) => !FIELDS.every(([f]) => r.correct[f]));
  lines.push('## Misses', '');
  if (misses.length === 0) lines.push('None.', '');
  else {
    lines.push('| Inquiry | Field | Expected | AI suggested | AI reason |', '| --- | --- | --- | --- | --- |');
    for (const r of misses) {
      for (const [field, label] of FIELDS) {
        if (!r.correct[field]) lines.push(`| ${r.name} | ${label} | ${r.expect[field]} | ${r.got[field]} | ${String(r.reason).replace(/\|/g, '/').replace(/\s+/g, ' ')} |`);
      }
    }
    lines.push('');
  }
  if (failed.length) lines.push('## AI failures', '', failed.map((r) => `- ${r.name}`).join('\n'), '', 'These inquiries stayed "Not triaged" in the app, which is the designed behavior when the AI service is unavailable.', '');
  if (missing.length) lines.push('## Not found', '', `${missing.map((r) => r.name).join(', ')}. Run \`npm run db:seed\` to restore the demo inquiries.`, '');

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, lines.join('\n'));
  console.log(`\nResults written to docs/ai-accuracy-results.md`);
}

main()
  .catch((err) => {
    console.error(`Accuracy test failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => knex.destroy());
