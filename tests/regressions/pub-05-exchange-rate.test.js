// PUB-05: a hanging exchange-rate service must not slow the public pages.
//   - the call waits at most 1.5 seconds (it used to wait 4);
//   - a failed call is remembered for 30 minutes: five page views make ONE call;
//   - pages that show no dollar amount (the Projects tab) never call it;
//   - the rate is labeled with the day in the display time zone.

const net = require('node:net');

// The "service" accepts the connection and never answers. Its address is put in
// the environment BEFORE the app (and so config) is loaded.
const PORT = 7790 + (Number(process.env.TEST_PORT_OFFSET) || 0);
process.env.EXCHANGE_RATE_URL = `http://127.0.0.1:${PORT}/v6/latest/SBD`;

const t = require('./lib')(__filename);

t.run(async ({ client, sql }) => {
  let calls = 0;
  const sockets = [];
  // Count requests (a request line arrives), not connections: a client may open a spare connection.
  const hang = net.createServer((socket) => { sockets.push(socket); socket.on('error', () => {}); socket.once('data', () => { calls += 1; }); });
  await new Promise((resolve) => { hang.listen(PORT, '127.0.0.1', resolve); });
  const { localDay, fmtDate } = require('../../src/view-helpers');
  const web = client();
  const timed = async (path) => { const start = Date.now(); const res = await web.get(path); return { res, ms: Date.now() - start }; };

  await sql('delete from core.exchange_rate');
  const business = (await sql("select p.slug from core.project p join core.project_type t on t.id = p.project_type_id where t.code = 'business' and p.is_active order by p.name limit 1"))[0];

  // --- the Projects tab shows no dollar amount, so it never asks
  const projects = await timed('/projects');
  t.check('the Projects tab loads fast and does not call the rate service', projects.res.status === 200 && projects.ms < 1000 && calls === 0, `${projects.ms} ms, ${calls} calls`);

  // --- the Businesses tab waits for the timeout once
  const first = await timed('/projects?tab=businesses');
  t.check('the first view that needs the rate waits at most about 1.5 seconds (not 4)', first.res.status === 200 && first.ms >= 1300 && first.ms < 3000, `${first.ms} ms`);
  t.check('...and called the service once', calls === 1, String(calls));

  // --- the failure is remembered: four more views are fast and make no call
  const times = [];
  for (let i = 0; i < 2; i += 1) times.push((await timed('/projects?tab=businesses')).ms);
  times.push((await timed(`/businesses/${business.slug}`)).ms);
  times.push((await timed('/projects?tab=businesses')).ms);
  t.check('later views are fast (the failed call is remembered)', times.every((ms) => ms < 1000), times.join(', ') + ' ms');
  t.check('five views in all made exactly one call to the service', calls === 1, String(calls));
  t.check('the page still shows the business revenue in SBD', first.res.text.includes('SBD'));

  // --- the label uses the display-time-zone day
  await sql("insert into core.exchange_rate (base_currency, quote_currency, rate, rate_date) values ('SBD', 'USD', 0.1185, ?)", [localDay()]);
  const labeled = await timed('/projects?tab=businesses');
  t.check('a rate saved for today is labeled with that day, as fmtDate shows it', labeled.res.text.includes(`exchange rate of ${fmtDate(localDay())} `) && !labeled.res.text.includes('most recent rate we could get'), `${localDay()} -> ${fmtDate(localDay())}`);
  t.check('...and fetching is not attempted when today\'s rate is saved', calls === 1);

  sockets.forEach((s) => s.destroy());
  hang.close();
});
