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
const accounts = require('./accounts');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

async function codeIds(table) {
  const rows = await knex(table).select('id', 'code');
  return Object.fromEntries(rows.map((r) => [r.code, r.id]));
}

/** An open, non-archived problem (what the public may see), or undefined. */
function findOpenProblem(id) {
  return knex('open_problem as p')
    .join('problem_status as s', 's.id', 'p.problem_status_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .where('p.id', Number(id) || 0)
    .andWhere('s.code', 'open')
    .whereNull('p.archived_at')
    .first('p.*', 'pl.name as pillar_name', 'pl.slug as pillar_slug');
}

/** Checks the public application form. Returns { values, errors }. */
function validateApplication(body) {
  const values = {
    team_name: clean(body.team_name, 150),
    university: clean(body.university, 150),
    program: clean(body.program, 150),
    team_size: clean(body.team_size, 5),
    lead_name: clean(body.lead_name, 200),
    lead_email: clean(body.lead_email, 254).toLowerCase(),
    proposal: clean(body.proposal, 8000),
    consent: body.consent === 'yes',
  };
  const errors = {};
  if (!values.team_name) errors.team_name = 'Enter a team name.';
  if (!values.university) errors.university = 'Enter your university.';
  const size = Number(values.team_size);
  if (!values.team_size || !Number.isInteger(size) || size < 1 || size > 50) errors.team_size = 'Enter how many students are on the team (1 to 50).';
  if (!values.lead_name) errors.lead_name = 'Enter the name of the team lead.';
  if (!EMAIL.test(values.lead_email)) errors.lead_email = 'Enter a valid email address, like name@university.edu.';
  if (values.proposal.length < 50) errors.proposal = 'Describe your proposal in at least a few sentences (50 characters or more).';
  if (!values.consent) errors.consent = 'Tick the box to agree to be contacted about this application.';
  return { values, errors };
}

/**
 * Saves an application. The lead is matched to one CRM contact by email
 * (created if missing, with the university as their organization).
 */
async function createApplication(problem, values) {
  const statuses = await codeIds('application_status');
  const result = await knex.transaction(async (trx) => {
    let contact = await trx('contact').whereRaw('lower(email) = ?', [values.lead_email]).first('id', 'organization_id');
    let organization = await trx('organization').whereRaw('lower(name) = ?', [values.university.toLowerCase()]).first('id');
    if (!organization) [organization] = await trx('organization').insert({ name: values.university }).returning('id');

    if (!contact) {
      const [first, ...rest] = values.lead_name.split(/\s+/);
      const contactStatus = await trx('contact_status').where({ code: 'new' }).first('id');
      [contact] = await trx('contact')
        .insert({ first_name: first.slice(0, 100), last_name: rest.join(' ').slice(0, 100) || '-', email: values.lead_email, organization_id: organization.id, contact_status_id: contactStatus.id })
        .returning('id');
      await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: null, to_status_id: contactStatus.id });
    } else if (!contact.organization_id) {
      await trx('contact').where({ id: contact.id }).update({ organization_id: organization.id });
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

  // A short receipt. Not awaited: the team sees their confirmation page at once.
  email
    .send({
      to: values.lead_email,
      type: 'university',
      contactId: result.contactId,
      subject: `We received your application: ${problem.title}`,
      text: `Dear ${values.lead_name.split(/\s+/)[0]},\n\nThank you for applying to work on "${problem.title}" with Solomon Rise & Care Association. Reviewers score every application against the same rubric, and we will email you with the result.${email.SIGNATURE}`,
    })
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
  return email.send({
    to: app.email,
    type: 'university',
    contactId: app.contact_id,
    sentByUserId,
    subject: `Your team was approved: ${app.title}`,
    text: `Dear ${app.first_name},\n\nGood news: team ${app.team_name} has been approved to work on "${app.title}".\n\nFunding is released at milestones. After each milestone, use your team's private link to send a short progress report. Keep this link safe and share it only with your team:\n\n${reportUrl(token)}\n\nWe will be in touch about the milestones and dates.${email.SIGNATURE}`,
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
