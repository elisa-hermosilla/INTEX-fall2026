// Markdown for long site content (stories, About history, business
// profiles, pillar text, board bios, donor updates). It is rendered on the
// server only, so no Markdown library is sent to visitors' browsers.

const MarkdownIt = require('markdown-it');
// The same cleaning code runs in the browser before the visual editor starts.
const sanitize = require('../../public/js/md-sanitize');

// html: false means any HTML typed into a text field is shown as text, never
// run. That is what makes staff-entered content safe to output unescaped.
//
// breaks: true (v0.4, SITE-02): one Enter is a line break. People type a line,
// press Enter and expect the next line below it; the visual editor stores that
// as a single newline, which used to run the two lines together. A blank line
// still starts a new paragraph.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: true });

// Links to other sites open safely.
const defaultLinkOpen = md.renderer.rules.link_open || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const href = tokens[idx].attrGet('href') || '';
  if (/^https?:\/\//i.test(href)) tokens[idx].attrSet('rel', 'noopener noreferrer');
  return defaultLinkOpen(tokens, idx, options, env, self);
};

// Images in page and story text may come only from this site (v0.4, ENT-11):
// a picture hosted elsewhere would make every visitor's browser call that
// server, and lets an outsider change what the page shows after it is
// published. Any other image is shown as its description text.
const defaultImage = md.renderer.rules.image || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const src = tokens[idx].attrGet('src') || '';
  if (!sanitize.isSameSiteImage(src)) return md.utils.escapeHtml(tokens[idx].content || '');
  return defaultImage(tokens, idx, options, env, self);
};

/** Markdown text to safe HTML. Output it in EJS with <%- %>. */
function render(text) {
  return md.render(String(text || ''));
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/**
 * Plain text of Markdown (v0.4, SITE-01): the page as a visitor reads it, with
 * no asterisks or link addresses. Used for meta descriptions and cards.
 */
function plain(text) {
  return render(text)
    .replace(/<\/(p|li|h[1-6]|blockquote|tr)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m])
    .replace(/\s+/g, ' ')
    .trim();
}

/** Plain-text summary of Markdown, for cards and meta descriptions. */
function excerpt(text, maxLength = 180) {
  const flat = plain(text);
  if (flat.length <= maxLength) return flat;
  return `${flat.slice(0, maxLength).replace(/\s+\S*$/, '')}…`;
}

/**
 * Markdown made safe to hand to the visual editor (v0.4, SEC-07): raw HTML,
 * unsafe links and images from other sites are taken out, so only Markdown
 * formatting survives. The content security policy remains the second layer.
 */
function forEditor(text) {
  // Only the safety step runs here. The editor script also turns hard line
  // breaks into plain newlines when it loads the text, but that never touches
  // the stored value, so an untouched field is saved exactly as it was.
  return sanitize.stripRawHtml(text);
}

module.exports = { render, plain, excerpt, forEditor };
