'use strict';
// Blog bodies are plain text with a small, fixed set of marks:
//   "## Heading"   "- item" lists   "1. item" lists   **bold**
//   [label](/path) and [label](https://site) links, plus bare URLs.
// Everything else is escaped, so a body can never carry HTML. The
// client renders the same marks in client/src/blogMarkup.tsx; change
// both together.
const INLINE = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((\/[^\s)]*|https?:\/\/[^\s)]+)\)/g;

function parseBlog(body) {
  const out = [];
  for (const raw of String(body || '').replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    let lines = raw.split('\n').map((x) => x.trim()).filter(Boolean);
    while (lines.length && /^## /.test(lines[0])) {
      out.push({ type: 'h2', text: lines[0].slice(3).trim() });
      lines = lines.slice(1);
    }
    if (!lines.length) continue;
    // A lead-in line directly above a list stays a paragraph.
    let run = null;
    for (const line of lines) {
      const type = /^- /.test(line) ? 'ul' : /^\d+\. /.test(line) ? 'ol' : 'p';
      const text = line.replace(/^(- |\d+\. )/, type === 'p' ? '$&' : '');
      if (type === 'p') {
        if (run && run.type === 'p') run.text += ' ' + text;
        else { run = { type: 'p', text }; out.push(run); }
      } else if (run && run.type === type) run.items.push(text);
      else { run = { type, items: [text] }; out.push(run); }
    }
  }
  return out;
}
function plainInline(text) { return String(text || '').replace(INLINE, (m, b, label) => b || label); }
function plainBlog(body) {
  return parseBlog(body).filter((b) => b.type !== 'h2')
    .map((b) => (b.items ? b.items.map(plainInline).join('; ') : plainInline(b.text))).join(' ');
}
// Headings that ask a question, each with the text that answers it.
function blogFaq(body) {
  const faq = [];
  let cur = null;
  for (const b of parseBlog(body)) {
    if (b.type === 'h2') {
      cur = /\?$/.test(b.text) ? { q: plainInline(b.text), a: '' } : null;
      if (cur) faq.push(cur);
    } else if (cur) {
      const t = b.items ? b.items.map(plainInline).join('; ') : plainInline(b.text);
      if (/^This is general (information|guidance|educational)/i.test(t)) { cur = null; continue; }
      cur.a += (cur.a ? ' ' : '') + t;
    }
  }
  return faq.filter((f) => f.a);
}
function blogHtml(body, esc, linkify) {
  const inline = (text) => {
    let html = ''; let at = 0;
    for (const m of String(text).matchAll(INLINE)) {
      html += linkify(text.slice(at, m.index)); at = m.index + m[0].length;
      if (m[1]) html += `<strong>${esc(m[1])}</strong>`;
      else html += m[3].startsWith('/') ? `<a href="${esc(m[3])}">${esc(m[2])}</a>` : `<a href="${esc(m[3])}" target="_blank" rel="noreferrer">${esc(m[2])}</a>`;
    }
    return html + linkify(text.slice(at));
  };
  return parseBlog(body).map((b) => (b.type === 'h2' ? `<h2>${esc(plainInline(b.text))}</h2>`
    : b.items ? `<${b.type}>${b.items.map((x) => `<li>${inline(x)}</li>`).join('')}</${b.type}>`
      : `<p>${inline(b.text)}</p>`)).join('');
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// "2026-12-22" reads as December 22, 2026, with no time zone involved.
function longDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
  return m && MONTHS[+m[2] - 1] ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}` : d || '';
}

module.exports = { longDate, parseBlog, plainBlog, blogFaq, blogHtml };
