// University project board: shared rules for the public pages and the admin
// screens.
//
// How it works (team decisions):
//   - SR&C posts open problems. Student teams apply through a public form;
//     there are no student accounts and no roster (only a team size).
//   - Reviewers score each application against one shared rubric; an editor
//     or admin approves or declines.
//   - An approved team gets a private emailed link (a long random token; only
//     its hash is stored) for submitting a progress report per milestone.
//   - A milestone's funds can be released only after its progress report has
//     been accepted, and only once.

const config = require('../config');
const knex = require('../db/knex');
const email = require('../email');
const { render: renderEmail } = require('../email/render');
const accounts = require('./accounts');
const v = require('../validation');


async function codeIds(table) {
  const rows = await knex(table).select('id', 'code');
  return Object.fromEntries(rows.map((r) => [r.code, r.id]));
}

/** An open, non-archived problem (what the public may see), or undefined. */
function findOpenProblem(id) {
  return knex('open_problem as p')
    .join('problem_status as s', 's.id', 'p.problem_status_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .where('p.id', v.toId(id) || 0)
    .andWhere('s.code', 'open')
    .whereNull('p.archived_at')
    .first('p.*', 'pl.name as pillar_name', 'pl.slug as pillar_slug');
}

/** Checks the public application form. Returns { values, errors }. */
function validateApplication(body) {
  body = body && typeof body === 'object' ? body : {};
  const errors = {};
  // Reads one text field; the first problem for a field is the one shown.
  const field = (name, input, rules) => {
    const r = v.text(input, rules);
    if (r.error && !errors[name]) errors[name] = r.error;
    return r.value;
  };
  const size = v.number(body.team_size, { min: 1, max: 50, required: true, label: 'how many students are on the team' });
  const mail = v.email(body.lead_email, { label: "the team lead's email address" });
  const values = {
    team_name: field('team_name', body.team_name, { max: 150, required: true, label: 'a team name' }),
    university: field('university', body.university, { max: 150, required: true, label: 'your university' }),
    program: field('program', body.program, { max: 150, label: 'the program or course' }),
    // Kept as typed for the form; the number is checked here (plain digits, 1 to 50).
    team_size: typeof body.team_size === 'string' ? body.team_size.trim().slice(0, 5) : '',
    lead_name: field('lead_name', body.lead_name, { max: 200, required: true, label: 'the name of the team lead' }),
    lead_email: mail.value,
    proposal: field('proposal', body.proposal, { max: 8000, label: 'your proposal', multiline: true }),
    consent: v.isChecked(body.consent),
  };
  if (size.error) errors.team_size = size.error.startsWith('Enter') ? 'Enter how many students are on the team, using digits only (1 to 50).' : size.error;
  if (mail.error) errors.lead_email = mail.error;
  if (!errors.proposal && Array.from(values.proposal).length < 50) errors.proposal = 'Describe your proposal in at least a few sentences (50 characters or more).';
  if (!values.consent) errors.consent = 'Check the box to agree to be contacted about this application.';
  return { values, errors };
}

/**
 * Saves an application. The lead is matched to one CRM contact by email
 * (created if missing, with the university as their organization).
 *
 * Returns { applicationId, contactId }, or { duplicate: true } when the same
 * team already applied to this problem (unique index application_problem_team_uq,
 * on the problem and the lower-case team name). The contact and the
 * organization are created with INSERT ... ON CONFLICT, so two applications
 * arriving in the same moment never fail on the email or name index.
 */
async function createApplication(problem, values) {
  const statuses = await codeIds('application_status');
  let result;
  try {
    result = await knex.transaction(async (trx) => {
      await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [`inquiry:${values.lead_email}`]);
      const org = await trx.raw('insert into organization (name) values (?) on conflict (lower(name)) do update set name = organization.name returning id', [values.university]);
      const organizationId = org.rows[0].id;

      let contact = await trx('contact').whereRaw('lower(email) = ?', [values.lead_email]).first('id', 'organization_id');
      if (!contact) {
        const [first, ...rest] = values.lead_name.split(/\s+/);
        const contactStatus = await trx('contact_status').where({ code: 'new' }).first('id');
        const inserted = await trx.raw(
          'insert into contact (first_name, last_name, email, organization_id, contact_status_id) values (?, ?, ?, ?, ?) on conflict (lower(email)) do nothing returning id',
          [first.slice(0, 100), rest.join(' ').slice(0, 100) || '-', values.lead_email, organizationId, contactStatus.id]
        );
        contact = inserted.rows[0];
        if (contact) await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: null, to_status_id: contactStatus.id });
        else contact = await trx('contact').whereRaw('lower(email) = ?', [values.lead_email]).first('id', 'organization_id');
      } else if (!contact.organization_id) {
        await trx('contact').where({ id: contact.id }).update({ organization_id: organizationId });
      }

      const [application] = await trx('application')
        .insert({
          problem_id: problem.id,
          contact_id: contact.id,
          team_name: values.team_name,
          university: values.university,
          program: values.program || null,
          team_size: Number(values.team_size),
          proposal: values.proposal,
          application_status_id: statuses.submitted,
        })
        .returning('id');
      await trx('contact_note').insert({ contact_id: contact.id, author_user_id: null, body: `Applied to the university project "${problem.title}" as team ${values.team_name}.` });
      return { applicationId: application.id, contactId: contact.id };
    });
  } catch (err) {
    // The same team applying twice to one problem is refused, not an error page.
    if (v.uniqueViolation(err) === 'application_problem_team_uq') return { duplicate: true };
    throw err;
  }

  // A short receipt. Not awaited: the team sees their confirmation page at once.
  renderEmail('university_received', { firstName: values.lead_name.split(/\s+/)[0], problemTitle: problem.title })
    .then((message) => email.send({ to: values.lead_email, ...message, contactId: result.contactId }))
    .catch(() => {});
  return result;
}

const reportUrl = (token) => `${config.appBaseUrl}/university-projects/report/${token}`;

/**
 * Makes a new private progress-report link for an application and emails it
 * to the team lead. Only the token's hash is stored, so the link cannot be
 * read back from the database; sending again replaces the old link.
 */
async function sendReportLink(applicationId, sentByUserId) {
  const app = await knex('application as a').join('contact as c', 'c.id', 'a.contact_id').join('open_problem as p', 'p.id', 'a.problem_id').where('a.id', applicationId).first('a.id', 'a.team_name', 'a.contact_id', 'c.first_name', 'c.email', 'p.title');
  const token = accounts.randomToken();
  await knex('application').where({ id: applicationId }).update({ report_token_hash: accounts.hash(token) });
  const message = await renderEmail('university_approved', { firstName: app.first_name, teamName: app.team_name, problemTitle: app.title, reportUrl: reportUrl(token) });
  return email.send({
    to: app.email,
    ...message,
    contactId: app.contact_id,
    sentByUserId,
    // The link is a credential, so it is not kept in the email log in production.
    storedBody: 'Approval email with the private progress-report link (link not stored).',
  });
}

/** The approved application a progress-report token belongs to, or undefined. */
function findByReportToken(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return Promise.resolve(undefined);
  return knex('application as a')
    .join('application_status as s', 's.id', 'a.application_status_id')
    .join('open_problem as p', 'p.id', 'a.problem_id')
    .where('a.report_token_hash', accounts.hash(token))
    .andWhere('s.code', 'approved')
    .first('a.*', 'p.title as problem_title');
}

/** Milestones in order, each with its progress reports (newest first). */
async function milestonesFor(applicationId) {
  const milestones = await knex('milestone as m').leftJoin('staff_user as u', 'u.id', 'm.released_by').where('m.application_id', applicationId).orderByRaw('m.due_date nulls last, m.id').select('m.*', knex.raw("u.first_name || ' ' || u.last_name as released_by_name"));
  const reports = milestones.length
    ? await knex('progress_report as r').leftJoin('staff_user as u', 'u.id', 'r.accepted_by').whereIn('r.milestone_id', milestones.map((m) => m.id)).orderBy('r.submitted_at', 'desc').select('r.*', knex.raw("u.first_name || ' ' || u.last_name as accepted_by_name"))
    : [];
  return milestones.map((m) => {
    const mine = reports.filter((r) => r.milestone_id === m.id);
    return { ...m, reports: mine, hasAcceptedReport: mine.some((r) => r.accepted_at), hasWaitingReport: mine.some((r) => !r.accepted_at) };
  });
}

module.exports = { codeIds, findOpenProblem, validateApplication, createApplication, sendReportLink, findByReportToken, milestonesFor, reportUrl };
