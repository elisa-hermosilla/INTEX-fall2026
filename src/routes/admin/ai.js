// AI accuracy and cost (admins). Everything shown here is read from the
// database, so it reflects what the AI features actually did:
//   - report.v_triage_accuracy: how often staff kept each triage suggestion
//   - core.ai_call_log: every call, with tokens, estimated cost and failures
//   - docs/ai-accuracy-results.md: the latest run of `npm run ai:accuracy`

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const knex = require('../../db/knex');
const ai = require('../../ai');
const markdown = require('../../services/markdown');
const { requireAdmin } = require('../../middleware/auth');

const router = express.Router();
const RESULTS_FILE = path.join(__dirname, '..', '..', '..', 'docs', 'ai-accuracy-results.md');

router.get('/ai', requireAdmin, async (req, res) => {
  const [accuracy, triage, monthly, recentFailures] = await Promise.all([
    knex('v_triage_accuracy').first(),
    // How much of the inbox the AI has seen, and how much staff have decided.
    knex.raw(`
      select count(*) filter (where t.id is null)::int as not_triaged,
             count(*) filter (where t.decision = 'pending')::int as pending,
             count(*) filter (where t.decision = 'accepted')::int as accepted,
             count(*) filter (where t.decision = 'changed')::int as changed,
             count(*)::int as total
      from inquiry i left join ai_triage t on t.inquiry_id = i.id`),
    knex.raw(`
      select to_char(date_trunc('month', created_at), 'YYYY-MM') as month, feature, status,
             count(*)::int as calls, coalesce(sum(input_tokens), 0)::int as input_tokens,
             coalesce(sum(output_tokens), 0)::int as output_tokens, coalesce(sum(est_cost_usd), 0)::numeric as cost,
             round(avg(latency_ms))::int as avg_ms
      from ai_call_log
      group by 1, 2, 3
      order by 1 desc, 2, 3`),
    knex('ai_call_log').whereNot({ status: 'ok' }).orderBy('created_at', 'desc').limit(10).select('created_at', 'feature', 'status', 'model', 'error_message'),
  ]);

  // Roll the rows up per month for the totals line.
  const months = [];
  for (const row of monthly.rows) {
    let month = months.find((m) => m.month === row.month);
    if (!month) {
      month = { month: row.month, rows: [], calls: 0, failed: 0, cost: 0 };
      months.push(month);
    }
    month.rows.push(row);
    month.calls += row.calls;
    if (row.status !== 'ok') month.failed += row.calls;
    month.cost += Number(row.cost);
  }

  let resultsHtml = null;
  let resultsDate = null;
  if (fs.existsSync(RESULTS_FILE)) {
    resultsHtml = markdown.render(fs.readFileSync(RESULTS_FILE, 'utf8'));
    resultsDate = fs.statSync(RESULTS_FILE).mtime;
  }

  res.render('admin/ai/index', {
    title: 'AI accuracy',
    section: 'ai',
    accuracy: accuracy || { decided: 0 },
    triage: triage.rows[0],
    months,
    recentFailures,
    mode: ai.mode,
    model: ai.modelName,
    resultsHtml,
    resultsDate,
  });
});

module.exports = router;
