// Turns one set of data into both versions of an email:
//
//   html  views/emails/<name>.ejs      placed inside views/emails/layout.ejs
//   text  views/emails/<name>.txt.ejs  placed inside views/emails/layout.txt.ejs
//
// Both come from the same data, so the two versions can never say different
// things. TEMPLATES below is the list of every email the app sends; the
// admin "Email templates" page shows each one using its sample data.
//
// Why emails look so different from the rest of the app's HTML: mail
// programs (Outlook and Gmail above all) remove <link> stylesheets, most
// <style> rules, web fonts, JavaScript and background images. What works
// everywhere is a table layout with a style="" attribute on every element.
// So nothing here uses the site's CSS files or its CSS variables, and the
// colors are written out once, below.

const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const config = require('../config');
const markdown = require('../services/markdown');
const siteContact = require('../services/site-contact');
const { escapeHtml } = require('../view-helpers');

const DIR = path.join(__dirname, '..', '..', 'views', 'emails');

// The same values as public/css/tokens.css. Emails cannot read CSS
// variables, so the palette is repeated here, in this one place only.
const C = {
  canvas: '#F1F7FB', // --canvas
  surface: '#FFFFFF', // --surface
  ink: '#0E3038', // --ink
  muted: '#46606A', // --ink-muted
  border: '#D3E2EA', // --border
  accent: '#007F86', // --accent (buttons)
  accentText: '#FFFFFF', // --accent-text
  link: '#006C73', // --link
  tint: '#CDEFF0', // --accent-tint
  highlight: '#FFF1CC', // --highlight
  // Dark mode (only used inside the layout's small <style> block).
  darkCanvas: '#0B4A52', // --accent-dark
  darkText: '#F1F7FB', // --canvas
  darkLink: '#CDEFF0', // --accent-tint
};

// System fonts only: a web font would be one more download and most mail
// programs refuse it anyway.
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

// Inline styles shared by every template (S.p, S.h1 ...), so the look is
// decided here once and each template stays short.
const S = {
  h1: `margin:0 0 16px;font-family:${FONT};font-size:22px;line-height:1.3;font-weight:700;color:${C.ink};`,
  h2: `margin:24px 0 8px;font-family:${FONT};font-size:17px;line-height:1.35;font-weight:700;color:${C.ink};`,
  p: `margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:1.55;color:${C.ink};`,
  small: `margin:0 0 16px;font-family:${FONT};font-size:14px;line-height:1.5;color:${C.muted};`,
  link: `color:${C.link};text-decoration:underline;`,
  list: `margin:0 0 16px;padding:0 0 0 24px;font-family:${FONT};font-size:16px;line-height:1.55;color:${C.ink};`,
  li: 'margin:0 0 6px;',
  quote: `margin:0 0 16px;padding:12px 16px;border-left:4px solid ${C.border};background:${C.canvas};font-family:${FONT};font-size:15px;line-height:1.55;color:${C.ink};`,
  code: `margin:8px 0 20px;padding:14px 16px;background:${C.canvas};border:1px solid ${C.border};border-radius:8px;font-family:Consolas, Menlo, monospace;font-size:30px;line-height:1.2;font-weight:700;letter-spacing:6px;color:${C.ink};text-align:center;`,
  notice: `margin:0 0 16px;padding:10px 14px;background:${C.highlight};border-radius:8px;font-family:${FONT};font-size:14px;line-height:1.5;color:${C.ink};`,
  hr: `margin:24px 0;border:0;border-top:1px solid ${C.border};`,
};

/**
 * A "bulletproof" button: the color sits on a table cell, which every mail
 * program draws, instead of on CSS that some ignore. The same address is
 * written out underneath, for people whose mail program hides buttons or
 * who would rather copy the link.
 */
function button(label, url) {
  const href = escapeHtml(url);
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 12px;"><tr>
<td class="btn" align="center" bgcolor="${C.accent}" style="background:${C.accent};border-radius:8px;">
<a href="${href}" style="display:inline-block;padding:13px 28px;font-family:${FONT};font-size:16px;line-height:1.2;font-weight:700;color:${C.accentText};text-decoration:none;border-radius:8px;">${escapeHtml(label)}</a>
</td></tr></table>
<p style="${S.small}">If the button does not work, copy this link into your browser:<br><a href="${href}" style="${S.link}word-break:break-all;">${href}</a></p>`;
}

// Markdown written by staff (replies and newsletters) becomes HTML with the
// site's own renderer, which shows any typed HTML as plain text (html: false).
// The tags it produces are then given inline styles, because a mail program
// would otherwise show them in its own default look.
const MD_STYLES = {
  p: S.p,
  h1: S.h1,
  h2: S.h2,
  h3: S.h2,
  h4: S.h2,
  ul: S.list,
  ol: S.list,
  li: S.li,
  blockquote: S.quote,
  hr: S.hr,
  a: S.link,
  img: 'max-width:100%;height:auto;border:0;',
  code: `font-family:Consolas, Menlo, monospace;font-size:14px;background:${C.canvas};`,
  pre: `margin:0 0 16px;padding:12px;background:${C.canvas};font-size:14px;white-space:pre-wrap;`,
  table: `margin:0 0 16px;border-collapse:collapse;font-family:${FONT};font-size:15px;color:${C.ink};`,
  th: `padding:6px 10px;border:1px solid ${C.border};text-align:left;`,
  td: `padding:6px 10px;border:1px solid ${C.border};`,
};
function markdownHtml(text) {
  return markdown.render(text).replace(/<(p|h[1-4]|ul|ol|li|blockquote|hr|a|img|code|pre|table|th|td)(?=[\s>/])/g, (match, tag) => `<${tag} style="${MD_STYLES[tag]}"`);
}

/** Markdown to readable plain text, for the text version of the same email. */
function markdownText(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/^#{1,6}\s*(.+)$/gm, (m, heading) => heading.toUpperCase())
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/gm, '$1$2')
    .replace(/^\s*[*+]\s+/gm, '- ')
    .replace(/^>\s?/gm, '')
    .replace(/`/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------- the list
// name: {
//   type       the crm.email_message type it is saved under
//   label      what the admin preview page calls it
//   subject    (data) => subject line
//   preheader  (data) => the grey preview text an inbox shows after the subject
//   reason     the footer line saying why this person received the email
//   sample     made-up data for the preview page (also documents what the
//              template needs)
// }
const base = config.appBaseUrl;
const TEMPLATES = {
  mfa_code: {
    type: 'mfa_code',
    label: 'Sign-in code',
    // No code in the subject: subjects are saved in the email log, and a
    // working code must never be stored anywhere readable (v0.4, SEC-06).
    subject: () => 'Your SR&C sign-in code',
    preheader: (d) => `Your sign-in code expires in ${d.minutes} minutes.`,
    reason: 'You received this email because someone signed in to an SR&C account with this address.',
    sample: { code: '482913', minutes: 10 },
  },
  invite: {
    type: 'invite',
    label: 'Invite: set your password',
    subject: () => 'Set your password for Solomon Rise & Care Association',
    preheader: (d) => `Choose your password. The link works once and expires in ${d.hours} hours.`,
    reason: 'You received this email because an SR&C admin sent you a link to set the password for your account.',
    sample: { firstName: 'Mere', link: `${base}/invite/sample-token-not-real`, hours: 72 },
  },
  account_ready: {
    type: 'account_ready',
    label: 'Your account is ready',
    subject: () => 'Your SR&C account is ready',
    preheader: () => 'Your password is set. Here is where to sign in.',
    reason: 'You received this email because the password for your SR&C account was just set.',
    sample: { firstName: 'Mere', link: `${base}/admin`, fieldOnly: false },
  },
  password_reset: {
    type: 'password_reset',
    label: 'Password reset link',
    subject: () => 'Reset your SR&C password',
    preheader: (d) => `Use this link within ${d.expiresMinutes} minutes to choose a new password.`,
    reason: 'You received this email because a password reset was requested for this address.',
    sample: { name: 'Mere', resetUrl: `${base}/reset-password/sample-token-not-real`, expiresMinutes: 60 },
  },
  password_changed: {
    type: 'password_changed',
    label: 'Your password was changed',
    subject: () => 'Your SR&C password was changed',
    preheader: () => 'If this was not you, contact an SR&C admin right away.',
    reason: 'You received this email because the password for your SR&C account was changed.',
    sample: { name: 'Mere' },
  },
  auto_reply: {
    type: 'auto_reply',
    label: 'Inquiry auto-reply (to the person who wrote in)',
    subject: () => 'We received your message',
    preheader: () => 'Thank you for contacting us. We reply within 5 business days.',
    reason: 'You received this email because you sent a message through the Solomon Rise & Care Association website.',
    sample: { firstName: 'Hannah' },
  },
  owner_notification: {
    type: 'owner_notification',
    label: 'New inquiry assigned (to the staff owner)',
    subject: (d) => `${d.heading}: ${d.contactName}`,
    // addedBy is set for a contact staff added by hand (no inquiry was sent), v0.4 CRM-11.
    preheader: (d) => (d.addedBy ? `${d.contactName} was added by ${d.addedBy} and you are the owner.` : `${d.contactName} is waiting for a reply. Please answer within 5 business days.`),
    reason: 'You received this email because you are the SR&C staff member responsible for this contact.',
    sample: { heading: 'A new inquiry was assigned to you', ownerFirstName: 'Alex', contactName: 'Hannah Whitlock', addedBy: null, link: `${base}/admin/inquiries/1` },
  },
  // v0.5: Assign All sends each new owner ONE email that lists everything they
  // received, instead of one email per inquiry. It is stored as an
  // owner_notification, like the single notice, so the email log groups them.
  owner_notification_many: {
    type: 'owner_notification',
    label: 'Several inquiries assigned at once (to the staff owner)',
    subject: (d) => `${d.items.length} inquiries were assigned to you`,
    preheader: (d) => `${d.items.length} inquiries are waiting for a reply. Please answer within 5 business days.`,
    reason: 'You received this email because you are the SR&C staff member responsible for these contacts.',
    sample: {
      ownerFirstName: 'Alex',
      items: [
        { name: 'Hannah Whitlock', type: 'Donate', received: 'Dec 1', link: `${base}/admin/inquiries/1` },
        { name: 'Peter Maelasi', type: 'Partner with us', received: 'Dec 2', link: `${base}/admin/inquiries/2` },
      ],
      listLink: `${base}/admin/inquiries`,
    },
  },
  staff_reply: {
    type: 'staff_reply',
    label: 'Staff reply to an inquiry',
    subject: () => 'Re: your message to Solomon Rise & Care Association',
    preheader: () => 'A reply from the Solomon Rise & Care Association team.',
    reason: 'You received this email because you sent a message to Solomon Rise & Care Association and a member of our team replied.',
    sample: { body: 'Dear Hannah,\n\nThank you for writing. Sponsoring school fees is one of the most direct ways to help.\n\nHere is how it works:\n\n- You choose how many students to support.\n- We match you with families our field staff already know.\n- You receive a short update each term.\n\nYou can read more on our [Get Involved page](https://example.org/get-involved).\n\nWarm regards,\nAlex' },
  },
  donor_update: {
    type: 'donor_update',
    label: 'Donor Newsletter (and its test send)',
    subject: (d) => `${d.test ? '[TEST] ' : ''}${d.title}`,
    preheader: () => 'News and results from Solomon Rise & Care Association.',
    reason: 'You received this email because you asked for the Solomon Rise & Care Association donor newsletter.',
    sample: {
      title: 'October to December 2026: what your support did',
      test: false,
      unsubscribeUrl: `${base}/unsubscribe/0/sample-link`,
      body: 'Dear friends,\n\n## Clean water\n\nBetween October 1 and December 1, 2026, crews installed **12** water tanks, serving **214** people.\n\n## Education\n\nSchool fees were paid for **38** students.\n\n> "Now the children wash their hands before school." A mother in Guadalcanal\n\nThank you for standing with these families.\n\nThe SR&C team',
    },
  },
  university_received: {
    type: 'university',
    label: 'University application received',
    subject: (d) => `We received your application: ${d.problemTitle}`,
    preheader: () => 'Thank you for applying. Reviewers score every application against the same rubric.',
    reason: 'You received this email because your team applied to a Solomon Rise & Care Association university project.',
    sample: { firstName: 'Daniel', problemTitle: 'Low-cost rainwater filter for village tanks' },
  },
  university_approved: {
    type: 'university',
    label: 'University team approved (private report link)',
    subject: (d) => `Your team was approved: ${d.problemTitle}`,
    preheader: (d) => `Team ${d.teamName} has been approved. Your private progress-report link is inside.`,
    reason: 'You received this email because your team applied to a Solomon Rise & Care Association university project.',
    sample: { firstName: 'Daniel', teamName: 'Blue Lagoon Engineers', problemTitle: 'Low-cost rainwater filter for village tanks', reportUrl: `${base}/university-projects/report/sample-token-not-real` },
  },
};

// Template files are read once and kept (they only change with a deploy).
// In development they are read each time, so an edit shows on the next send.
const compiled = new Map();
function template(file, options) {
  if (config.isProduction && compiled.has(file)) return compiled.get(file);
  const fn = ejs.compile(fs.readFileSync(path.join(DIR, file), 'utf8'), { filename: path.join(DIR, file), ...options });
  compiled.set(file, fn);
  return fn;
}
// The text version is not HTML, so nothing in it is HTML-escaped.
const asText = { escape: (value) => (value === undefined || value === null ? '' : String(value)) };

/**
 * Renders one email. Returns a promise of { subject, html, text, type }.
 *
 *   name     a key of TEMPLATES
 *   data     the values that template needs (see its sample)
 *   options  baseUrl: the site address used for the logo and footer links.
 *            Defaults to APP_BASE_URL; the admin preview passes the address
 *            the admin is using, so the logo loads there too.
 *
 * Every value from `data` is escaped by the templates (<%= %>). The only
 * unescaped output is HTML this module builds itself: button() and the
 * Markdown renderer, both of which escape what they are given.
 */
async function render(name, data = {}, { baseUrl = config.appBaseUrl } = {}) {
  const entry = TEMPLATES[name];
  if (!entry) throw new Error(`Unknown email template "${name}"`);
  const contact = await siteContact.get();
  const subject = entry.subject(data);
  const shared = {
    ...data,
    subject,
    preheader: entry.preheader(data),
    reason: entry.reason,
    unsubscribeUrl: data.unsubscribeUrl || null,
    baseUrl,
    siteName: 'Solomon Rise & Care Association',
    office: { address: contact.address, email: contact.email },
    C,
    S,
    FONT,
  };
  const body = template(`${name}.ejs`)({ ...shared, button, markdownHtml });
  const html = template('layout.ejs')({ ...shared, body });
  const textBody = template(`${name}.txt.ejs`, asText)({ ...shared, markdownText });
  const text = template('layout.txt.ejs', asText)({ ...shared, body: textBody.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim() });
  return { subject, html, text: text.trim() + '\n', type: entry.type };
}

/** Every template with its label, for the admin preview page. */
function list() {
  return Object.entries(TEMPLATES).map(([name, t]) => ({ name, label: t.label, type: t.type }));
}

/** The made-up data the preview page uses for a template. */
function sample(name) {
  return TEMPLATES[name] ? { ...TEMPLATES[name].sample } : null;
}

module.exports = { render, list, sample, markdownText };
