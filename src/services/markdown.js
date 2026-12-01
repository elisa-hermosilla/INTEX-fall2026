// Markdown for long site content (stories, About history, business
// profiles, pillar text, board bios, donor updates). It is rendered on the
// server only, so no Markdown library is sent to visitors' browsers.

const MarkdownIt = require('markdown-it');

// html: false means any HTML typed into a text field is shown as text, never
// run. That is what makes staff-entered content safe to output unescaped.
const md = new MarkdownIt({ html: false, linkify: true, breaks: false, typographer: true });

// Links to other sites open safely.
const defaultLinkOpen = md.renderer.rules.link_open || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const href = tokens[idx].attrGet('href') || '';
  if (/^https?:\/\//i.test(href)) tokens[idx].attrSet('rel', 'noopener noreferrer');
  return defaultLinkOpen(tokens, idx, options, env, self);
};

/** Markdown text to safe HTML. Output it in EJS with <%- %>. */
function render(text) {
  return md.render(String(text || ''));
}

/** Plain-text summary of Markdown, for cards and meta descriptions. */
function excerpt(text, maxLength = 180) {
  const plain = String(text || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_#>`~]/g, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= maxLength) return plain;
  return `${plain.slice(0, maxLength).replace(/\s+\S*$/, '')}…`;
}

module.exports = { render, excerpt };
