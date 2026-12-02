// SEC-14, public parts:
//   - a new inquiry never changes an existing contact's newsletter opt-in,
//     organization or role, and the newly typed name is kept on the inquiry;
//   - the auto-reply does not quote the message back;
//   - the unsubscribe link opens a confirm page and changes nothing; the button
//     (POST) unsubscribes; the one-click List-Unsubscribe-Post request still works.
// PUB-06: the Contact quick form ignores inquiry_type.

const crypto = require('node:crypto');
const t = require('./lib')(__filename);

t.run(async ({ client, sql, knex }) => {
  const config = require('../../src/config');
  const updates = require('../../src/services/donor-updates');
  const visitor = client();

  // --- the repeat-submitter rule
  const seededContact = (await sql(`select c.id, c.email, c.first_name, c.last_name, c.job_title, c.organization_id, c.newsletter_opt_in_at from crm.contact c
                                    where c.newsletter_opt_in_at is null and c.erased_at is null and c.job_title is not null and c.organization_id is not null limit 1`))[0];
  t.check('there is a contact with a role and an organization and no newsletter opt-in', Boolean(seededContact));
  const region = (await knex('region').first('id')).id;
  const pillar = (await knex('pillar').first('id')).id;
  const support = (await knex('support_type').first('id')).id;
  const res = await visitor.post('/get-involved', {
    inquiry_type: 'business', name: 'Somebody Else Entirely', email: seededContact.email.toUpperCase(), organization: 'A Brand New Organization', job_title: 'Chief Imposter',
    region: String(region), pillars: String(pillar), support: String(support), message: 'Typed by someone who only knows the address.', consent: 'yes', newsletter: 'yes',
  });
  t.check('the inquiry is accepted', res.status === 303, String(res.status));
  const after = (await sql('select * from crm.contact where id = ?', [seededContact.id]))[0];
  t.check("the contact's newsletter opt-in did not change", after.newsletter_opt_in_at === null);
  t.check("the contact's organization did not change", after.organization_id === seededContact.organization_id);
  t.check("the contact's role did not change", after.job_title === seededContact.job_title);
  t.check("the contact's own name did not change", after.first_name === seededContact.first_name && after.last_name === seededContact.last_name);
  const inquiry = (await sql('select submitted_name, message from crm.inquiry where contact_id = ? order by id desc limit 1', [seededContact.id]))[0];
  t.check('the name typed on the form is stored on the inquiry', inquiry.submitted_name === 'Somebody Else Entirely', inquiry.submitted_name);

  // --- a new contact who ticks the newsletter box is opted in (that still works)
  await visitor.post('/get-involved', { inquiry_type: 'question', name: 'New Reader', email: 'new.reader@example.org', message: 'Hello there, I would like updates.', consent: 'yes', newsletter: 'yes' });
  const reader = (await sql("select id, newsletter_opt_in_at from crm.contact where email = 'new.reader@example.org'"))[0];
  t.check('a NEW contact who checks the newsletter box is opted in', Boolean(reader && reader.newsletter_opt_in_at));

  // --- the auto-reply does not relay the message
  await new Promise((resolve) => { setTimeout(resolve, 800); });
  const reply = (await sql("select body from crm.email_message where to_email = 'new.reader@example.org' and email_type = 'auto_reply' order by id desc limit 1"))[0];
  t.check('an auto-reply was sent', Boolean(reply));
  t.check('the auto-reply says we received the message but does not quote it', reply && /received your message/.test(reply.body) && !reply.body.includes('would like updates'), reply && reply.body.slice(0, 120));

  // --- the Contact quick form ignores inquiry_type
  await visitor.post('/contact', { name: 'Type Forcer', email: 'type.forcer@example.org', message: 'I will try to make this a donor inquiry.', consent: 'yes', inquiry_type: 'donor' });
  const forced = (await sql("select t.code from crm.inquiry i join crm.contact c on c.id = i.contact_id join crm.inquiry_type t on t.id = i.inquiry_type_id where c.email = 'type.forcer@example.org'"))[0];
  t.check('inquiry_type sent to the Contact form is ignored (saved as a question)', forced && forced.code === 'question', forced && forced.code);

  // --- over-long and odd input is refused with a message, never cut or a 500 (ERR-05, ERR-07)
  const long = await visitor.post('/contact', { name: 'Long Writer', email: 'long.writer@example.org', message: 'x'.repeat(5001), consent: 'yes' });
  t.check('a message over 5,000 characters is refused with a field message', long.status === 422 && /5,000 characters/.test(long.text), String(long.status));
  const crlf = await visitor.post('/contact', { name: 'Line Breaker', email: 'line.breaker@example.org', message: 'a\r\n'.repeat(2400), consent: 'yes' });
  t.check('line breaks count as one character', crlf.status === 303, String(crlf.status));
  const dots = await visitor.post('/contact', { name: 'Dots', email: 'a..b@example.org', message: 'hello', consent: 'yes' });
  t.check('an email with consecutive dots is refused', dots.status === 422 && /email/i.test(dots.text));
  const arrayName = await visitor.send('POST', '/contact', { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name[]=a&name[]=b&email=x%40example.org&message=hi&consent=yes' });
  t.check('an array where text is expected is a field message, not a 500', arrayName.status === 422, String(arrayName.status));
  const noBody = await visitor.send('POST', '/get-involved', { headers: { 'content-type': 'text/plain' }, body: 'hello' });
  t.check('a post with the wrong content type shows the form with messages (ERR-04)', noBody.status === 422 && noBody.text.includes('error-summary'), String(noBody.status));
  const dupPillars = await visitor.send('POST', '/get-involved', { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `inquiry_type=business&name=Dup+Pillars&email=dup.pillars%40example.org&organization=Dup+Org&region=${region}&pillars=${pillar}&pillars=${pillar}&support=${support}&support=${support}&message=hi&consent=yes` });
  t.check('repeated pillar and support values are de-duplicated, not a 500', dupPillars.status === 303, String(dupPillars.status));
  const dupRows = (await sql("select count(*)::int n from crm.inquiry_pillar ip join crm.inquiry i on i.id = ip.inquiry_id join crm.contact c on c.id = i.contact_id where c.email = 'dup.pillars@example.org'"))[0].n;
  t.check('...and saved once', dupRows === 1, String(dupRows));

  // --- unsubscribe
  const optedIn = reader.id;
  const link = `/unsubscribe/${optedIn}/${crypto.createHmac('sha256', config.sessionSecret).update(`unsubscribe:${optedIn}`).digest('hex').slice(0, 40)}`;
  t.check('the helper agrees with the link built here', updates.validUnsubscribe(optedIn, link.split('/').pop()));
  const opened = await visitor.get(link);
  t.check('opening the link shows a confirm page with an Unsubscribe button', opened.status === 200 && /<button[^>]*type="submit"[^>]*>Unsubscribe<\/button>/.test(opened.text), String(opened.status));
  const stillIn = (await sql('select newsletter_opt_in_at from crm.contact where id = ?', [optedIn]))[0].newsletter_opt_in_at;
  t.check('opening the link (a mail scanner would) changed nothing', stillIn !== null);
  const pressed = await visitor.post(link, { confirm: 'yes' });
  t.check('the button unsubscribes and goes back to the address', pressed.status === 303 && pressed.location === link, `${pressed.status} ${pressed.location}`);
  t.check('the contact is now unsubscribed', (await sql('select newsletter_opt_in_at from crm.contact where id = ?', [optedIn]))[0].newsletter_opt_in_at === null);
  const done = await visitor.get(link);
  t.check('the address now says "You are unsubscribed"', done.status === 200 && done.text.includes('You are unsubscribed'));
  // one-click, from a mail provider
  await knex('contact').where({ id: optedIn }).update({ newsletter_opt_in_at: new Date() });
  const oneClick = await client().post(link, { 'List-Unsubscribe': 'One-Click' });
  t.check('the one-click List-Unsubscribe-Post request still works (plain 200)', oneClick.status === 200 && /^text\/plain/.test(oneClick.headers.get('content-type')) && oneClick.text === 'Unsubscribed.', `${oneClick.status} ${oneClick.text}`);
  t.check('...and unsubscribed the contact', (await sql('select newsletter_opt_in_at from crm.contact where id = ?', [optedIn]))[0].newsletter_opt_in_at === null);
  const bad = await visitor.get(`/unsubscribe/${optedIn}/${'a'.repeat(40)}`);
  t.check('a bad link says it is not valid (404)', bad.status === 404 && bad.text.includes('This link is not valid'), `${bad.status} ${bad.text.slice(0, 200)}`);
});
