// PUB-01: the public form limit counts only ACCEPTED submissions (10 an hour per
// form, a separate counter for each form). Before v0.4, five posts with a
// mistyped email used up the hour for every public form, for everyone on the
// same network. PUB-02 (server side): the refusal sent to the pop-up is plain
// text with status 429, and the refusal page for a browser is a normal public page.

const t = require('./lib')(__filename);

t.run(async ({ client, sql }) => {
  const visitor = client();
  const good = (n) => ({ inquiry_type: 'question', name: `Limit Tester ${n}`, email: `limit.test.${n}@example.org`, message: `A real question number ${n}.`, consent: 'yes' });

  // --- five mistakes, then a correct post
  let allRefused = true;
  for (let i = 0; i < 5; i += 1) {
    const res = await visitor.post('/get-involved', { ...good(0), email: 'not-an-email' });
    if (res.status !== 422) allRefused = false;
  }
  t.check('five posts with a mistyped email are each refused with 422', allRefused);
  const fixed = await visitor.post('/get-involved', good(1));
  t.check('the corrected sixth post is accepted (no lock-out)', fixed.status === 303 && fixed.location === '/get-involved/thanks', `${fixed.status} ${fixed.location}`);

  // The same for the Contact form and for another kind of mistake (missing consent).
  for (let i = 0; i < 6; i += 1) await visitor.post('/contact', { name: 'x', email: 'a@b.co', message: 'hi' });
  const contact = await visitor.post('/contact', { name: 'Contact Tester', email: 'limit.contact@example.org', message: 'A real message.', consent: 'yes' });
  t.check('six refused Contact posts do not block the seventh', contact.status === 303, String(contact.status));

  // --- honeypot hits look accepted and save nothing (any shape of the field)
  const before = (await sql('select count(*)::int n from crm.inquiry'))[0].n;
  const bot1 = await visitor.post('/get-involved', { ...good(2), website: 'http://spam.example' });
  const bot2 = await visitor.send('POST', '/get-involved', { form: undefined, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `${new URLSearchParams(good(3))}&website%5B%5D=spam` });
  t.check('a honeypot hit gets the normal confirmation', bot1.status === 303 && bot2.status === 303, `${bot1.status} ${bot2.status}`);
  t.check('...in either shape (website and website[]) and saves nothing', (await sql('select count(*)::int n from crm.inquiry'))[0].n === before);

  // --- separate counters: use up the inquiry form (1 accepted + 2 honeypot so far = 3), then Contact still works
  let status = 0;
  for (let i = 10; i < 22 && status !== 429; i += 1) status = (await visitor.post('/get-involved', good(i))).status;
  t.check('the inquiry form stops accepting after its ten accepted posts', status === 429, String(status));
  const refused = await visitor.post('/get-involved', good(40));
  t.check('the browser refusal is a normal public page with the message', refused.status === 429 && refused.text.includes('site-footer') && refused.text.includes('several messages'), String(refused.status));
  const popup = await visitor.send('POST', '/get-involved', { form: good(41), headers: { 'x-requested-with': 'srca-inquiry-dialog' } });
  t.check('the pop-up gets the sentence as plain text with status 429', popup.status === 429 && /^text\/plain/.test(popup.headers.get('content-type')) && popup.text === "You've sent several messages. Please try again in an hour or email us.", `${popup.status} ${popup.text.slice(0, 80)}`);
  const other = await visitor.post('/contact', { name: 'Second Contact', email: 'limit.contact2@example.org', message: 'Another real message.', consent: 'yes' });
  t.check('the Contact form has its own counter and still accepts', other.status === 303, String(other.status));
});
