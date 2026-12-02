// Cleaning Markdown before it reaches the visual editor, and the editor's own
// HTML sanitizer (v0.4, SEC-07).
//
// WHY: a field worker's note can hold raw HTML (<img onerror=...>, a
// position:fixed overlay, a javascript: link, an image from another site).
// The public site is safe because Markdown is rendered there with HTML off.
// The visual editor is not the public site: it used to turn that HTML into
// real elements inside the admin page, where only the content security policy
// stood in the way. Two layers now, so only Markdown formatting survives:
//
//   1. stripRawHtml(markdown) removes raw HTML, unsafe link addresses and
//      images from other sites BEFORE the text is handed to the editor. It
//      runs on the server (src/services/markdown.js: forEditor) and again in
//      the browser (admin-editor.js), because stories and newsletters, which
//      use the same editor, are rendered by other templates.
//   2. sanitizeHtml(html) is given to the editor as its own sanitizer, for
//      any HTML the editor builds from what it is given or what is pasted.
//
// One file for both places, so the server and the browser cannot disagree.
// It is plain JavaScript with no dependencies.

(function (root) {
  'use strict';

  // An address a link may have: web, mail, phone, a page on this site, or a
  // bare relative path. Anything with another scheme (javascript:, data:,
  // vbscript:) is refused.
  function isSafeLink(url) {
    var u = String(url || '').trim();
    if (u === '') return true;
    // Entities can hide a scheme ("javascript&#58;"): refuse any address that
    // uses one unless it is a plain web address.
    if (/&#?\w+;/.test(u) && !/^https?:\/\//i.test(u)) return false;
    if (/^(https?:\/\/|mailto:|tel:)/i.test(u)) return true;
    if (/^\/(?![\/\\])/.test(u) || /^[#?]/.test(u)) return true;
    return u.indexOf(':') === -1; // no scheme at all: a relative address
  }

  // Images may come from this site only: a picture hosted elsewhere would let
  // anyone who writes a note make the admin page call their server.
  function isSameSiteImage(url) {
    return /^\/(?![\/\\])/.test(String(url || '').trim());
  }

  var CODE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/;
  var TAG = /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:"[^"]*"|'[^']*'|[^<>"'])*>/g;
  var AUTOLINK = /<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)>/g;

  function cleanProse(text) {
    var held = [];
    // Autolinks look like tags: set the safe ones aside while tags are removed.
    text = text.replace(AUTOLINK, function (whole, target) {
      if (!isSafeLink(target) || /^(javascript|data|vbscript):/i.test(target)) return '';
      held.push(whole);
      return '' + (held.length - 1) + '';
    });
    text = text
      .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(TAG, '');
    // Inline links and images: [text](address) and ![alt](address).
    text = text.replace(/(!?)\[([^\]]*)\]\(\s*<?([^)\s>]*)>?([^)]*)\)/g, function (whole, bang, label, url) {
      if (bang) return isSameSiteImage(url) ? whole : label;
      return isSafeLink(url) ? whole : label;
    });
    // Reference definitions: [1]: javascript:...
    text = text.replace(/^[ ]{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(\s.*)?$/gm, function (whole, url) {
      return isSafeLink(url) ? whole : '';
    });
    return text.replace(/(\d+)/g, function (whole, n) { return held[Number(n)]; });
  }

  /** Markdown text with raw HTML, unsafe links and outside images taken out. */
  function stripRawHtml(markdown) {
    return String(markdown || '')
      .split(CODE)
      .map(function (part, i) { return i % 2 === 1 ? part : cleanProse(part); })
      .join('');
  }

  // ---------------------------------------------------------------- round trip (SITE-02)
  // The editor treats every line as its own paragraph and writes one newline
  // between them; the public site shows one newline as a line break (markdown-it
  // breaks: true). Two things used to change text nobody touched:
  //   - a hard line break ("Line one" + two spaces + newline) lost its break:
  //     the editor joined the lines into "Line oneLine two";
  //   - a bare web address with underscores got backslashes ("x\_y\_z"), so the
  //     public link broke.
  // toEditor() turns hard breaks into plain newlines before the editor sees the
  // text (which the site shows as the same break), and fromEditor() removes
  // the backslashes the editor adds inside bare web addresses.

  function mapOutsideCode(text, fn) {
    return String(text || '').split(CODE).map(function (part, i) { return i % 2 === 1 ? part : fn(part); }).join('');
  }

  /** What to hand to the visual editor: cleaned of HTML, with hard breaks as plain newlines. */
  function toEditor(markdown) {
    return mapOutsideCode(stripRawHtml(markdown), function (part) {
      return part.replace(/\r\n?/g, '\n').replace(/[ \t]{2,}\n/g, '\n').replace(/\\\n/g, '\n');
    });
  }

  /** What to keep from the visual editor: its Markdown, tidied and with web addresses restored. */
  function fromEditor(markdown) {
    // The editor writes "<br>" for an empty paragraph; raw HTML is off on the site, so drop it.
    var text = String(markdown || '').replace(/^\s*<br\s*\/?>\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    return mapOutsideCode(text, function (part) {
      return part.replace(/(^|[\s(])(https?:\/\/[^\s<>)\]]+)/g, function (whole, lead, url) {
        return lead + url.replace(/\\([_*~])/g, '$1');
      });
    });
  }

  // ---------------------------------------------------------------- the editor's sanitizer
  var ALLOWED_TAGS = {
    p: 1, br: 1, hr: 1, strong: 1, b: 1, em: 1, i: 1, del: 1, s: 1, code: 1, pre: 1, blockquote: 1,
    ul: 1, ol: 1, li: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1, a: 1, img: 1,
    table: 1, thead: 1, tbody: 1, tr: 1, th: 1, td: 1, span: 1, div: 1, input: 1,
  };
  // The few attributes the editor itself needs; everything else (style, on*, ...) goes.
  var ALLOWED_ATTRS = { href: 1, src: 1, alt: 1, title: 1, colspan: 1, rowspan: 1, type: 1, checked: 1, disabled: 1, 'data-task-checked': 1 };

  /** HTML with only formatting tags, no script, no event handlers, no outside images. Browser only. */
  function sanitizeHtml(html) {
    if (typeof document === 'undefined') return '';
    var doc = new DOMParser().parseFromString('<body>' + String(html || '') + '</body>', 'text/html');
    (function walk(node) {
      Array.prototype.slice.call(node.childNodes).forEach(function (child) {
        if (child.nodeType === 8) { child.remove(); return; } // comment
        if (child.nodeType !== 1) return; // text stays
        var tag = child.tagName.toLowerCase();
        if (!ALLOWED_TAGS[tag]) {
          // Remove the element and, for script and style, everything inside.
          if (/^(script|style|iframe|object|embed|svg|math|form|link|meta|base|template|textarea|select|button)$/.test(tag)) { child.remove(); return; }
          while (child.firstChild) node.insertBefore(child.firstChild, child);
          child.remove();
          walk(node);
          return;
        }
        Array.prototype.slice.call(child.attributes).forEach(function (attr) {
          var name = attr.name.toLowerCase();
          var keep = ALLOWED_ATTRS[name] === 1;
          if (keep && name === 'href' && !isSafeLink(attr.value)) keep = false;
          if (keep && name === 'src' && !isSameSiteImage(attr.value)) keep = false;
          if (!keep) child.removeAttribute(attr.name);
        });
        if (tag === 'img' && !child.getAttribute('src')) { child.remove(); return; }
        if (tag === 'input' && child.getAttribute('type') !== 'checkbox') { child.remove(); return; }
        walk(child);
      });
    })(doc.body);
    return doc.body.innerHTML;
  }

  var api = { stripRawHtml: stripRawHtml, toEditor: toEditor, fromEditor: fromEditor, sanitizeHtml: sanitizeHtml, isSafeLink: isSafeLink, isSameSiteImage: isSameSiteImage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.srcaMdSanitize = api;
})(typeof window !== 'undefined' ? window : this);
