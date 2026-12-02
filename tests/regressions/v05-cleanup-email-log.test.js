// v0.5: `npm run cleanup` removes emails in the email log (crm.email_message)
// that are more than 2 years old, the same limit as sign-in records and what
// the privacy policy says. Newer emails stay, a dry run removes nothing, and
// an AI reply draft that pointed at a removed email keeps its text.

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const t = require('./lib')(__filename);

// Runs the real script, against this test's own local database (the
// environment already points at it; the shared database is never reachable).
function cleanup(...args) {
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'cleanup.js'), ...args], { env: process.env, encoding: 'utf8' });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

t.run(async ({ sql }) => {
  const insert = async (age, subject) => (await sql(
    `insert into crm.email_message (to_email, subject, body, email_type, status, created_at, sent_at)
     values ('old.mail@example.org', ?, 'text', 'other', 'sent', now() - ?::interval, now() - ?::interval) returning id`, [subject, age, age]))[0].id;
  const old = await insert('2 years 1 day', 'older than two years');
  const edge = await insert('1 year 11 months', 'just inside two years');
  const fresh = await insert('1 hour', 'sent today');
  // A draft that points at the old email: the link is cleared, the draft stays.
  const inquiry = (await sql('select id from crm.inquiry order by id limit 1'))[0];
  const draft = (await sql(
    `insert into crm.ai_reply_draft (inquiry_id, draft_text, status, email_message_id) values (?, 'A draft reply.', 'sent', ?) returning id`, [inquiry.id, old]))[0].id;
  const exists = async (id) => (await sql('select count(*)::int n from crm.email_message where id = ?', [id]))[0].n === 1;
  const audit = async () => (await sql('select count(*)::int n from core.audit_log'))[0].n;
  const auditBefore = await audit();

  const dry = cleanup('--dry-run');
  t.check('a dry run finishes and names the email log', dry.status === 0 && /emails in the email log older than 2 years/.test(dry.out), dry.out.slice(0, 300));
  t.check('a dry run counts the old email', /\b1\s+emails in the email log older than 2 years/.test(dry.out), dry.out.split('\n').find((l) => l.includes('email log')));
  t.check('a dry run removes nothing', (await exists(old)) && (await exists(edge)) && (await exists(fresh)));

  const real = cleanup();
  t.check('the cleanup finishes', real.status === 0, real.out.slice(0, 300));
  t.check('the email older than 2 years is removed', !(await exists(old)));
  t.check('an email just inside 2 years stays', await exists(edge));
  t.check('an email sent today stays', await exists(fresh));
  const kept = (await sql('select draft_text, email_message_id from crm.ai_reply_draft where id = ?', [draft]))[0];
  t.check('the reply draft that pointed at it keeps its text and loses only the link', Boolean(kept) && kept.draft_text === 'A draft reply.' && kept.email_message_id === null, JSON.stringify(kept));
  t.check('the audit log is never touched by the cleanup', (await audit()) === auditBefore);

  const again = cleanup();
  t.check('running it again removes nothing more', again.status === 0 && /\b0\s+emails in the email log older than 2 years/.test(again.out));
});
