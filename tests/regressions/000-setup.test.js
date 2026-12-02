// The regression tests' own safety check: they run against the local
// throwaway database, the demo data is there, and a demo account can sign in.

const t = require('./lib')(__filename);

t.run(async ({ http, sql, signIn, client }) => {
  const config = require('../../src/config');
  const where = new URL(config.db.url);
  t.check('the app is pointed at the local test database', where.hostname === '127.0.0.1' && where.port === '54331', `${where.hostname}:${where.port}`);
  t.check('email and AI are in their offline modes', config.email.mode === 'dev' && config.ai.mode === 'mock');

  const health = await http.get('/health');
  t.check('/health answers 200', health.status === 200, health.text.slice(0, 60));

  const counts = (await sql('select (select count(*)::int from core.project) projects, (select count(*)::int from crm.inquiry) inquiries, (select count(*)::int from field.field_entry) entries'))[0];
  t.check('the demo data is seeded', counts.projects >= 10 && counts.inquiries >= 30 && counts.entries >= 70, JSON.stringify(counts));

  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const dashboard = await admin.get('/admin');
  t.check('the admin demo account can sign in', dashboard.status === 200 && dashboard.text.includes('Dashboard'), String(dashboard.status));
});
