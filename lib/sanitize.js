'use strict';
/* CMS HTML sanitizer (shared by server.js CMS/onboarding and lib/mcp.js).
   Agent-role CMS can write bodyHtml / neighborhoodsHtml, which the client
   renders via dangerouslySetInnerHTML, so this is the stored-XSS boundary
   between an agent account and every visitor (and the owner's session).
   Regex-based, deliberately conservative: dangerous tags are removed with
   their content, event-handler / form-action / style attributes are
   stripped inside tags, and URL attributes keep only http(s), mailto,
   tel, fragment, and relative targets (data:image/* for img src only).
   Entity- and control-character-obfuscated schemes are decoded before
   the check so &#106;avascript: and java<TAB>script: cannot slip past. */
const DANGEROUS_PAIRED = /<\s*(script|style|iframe|object|form|svg|math|title|template|noscript|textarea|select|button|video|audio|frameset|applet)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi;
const DANGEROUS_SINGLE = /<\/?\s*(script|style|iframe|object|embed|form|link|meta|base|title|template|noscript|textarea|select|button|input|isindex|frame|frameset|applet|video|audio|source|track|details|svg|math)\b[^>]*\/?>/gi;

function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) || 0))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(parseInt(d, 10) || 0))
    .replace(/&colon;/gi, ':').replace(/&tab;/gi, '\t').replace(/&newline;/gi, '\n')
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&apos;/gi, "'");
}
function urlAllowed(rawValue, attr) {
  const v = decodeEntities(rawValue).replace(/[\u0000-\u0020\u007f]/g, '');
  if (!v || v.startsWith('#') || v.startsWith('/') || v.startsWith('./') || v.startsWith('../')) return true;
  if (/^(https?|mailto|tel):/i.test(v)) return true;
  if (attr === 'src' && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(v)) return true;
  // No scheme at all (relative path like page.html) is fine; any other
  // scheme (javascript:, vbscript:, data:text/html, file:, ...) is not.
  return !/^[a-z][a-z0-9+.-]*:/i.test(v);
}
function cleanTag(tag) {
  // Strip event handlers, form actions, inline style, srcset/ping, and
  // neutralize unsafe URL attributes. Attribute forms: double-quoted,
  // single-quoted, or unquoted, with optional spaces around '='.
  return tag.replace(/[\s/]+([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*("[^"]*"|'[^']*'|[^\s"'`=<>]+))?/g, (whole, name, rawVal) => {
    const attr = name.toLowerCase();
    if (attr.startsWith('on') || attr === 'formaction' || attr === 'xlink:href' || attr === 'style' || attr === 'srcset' || attr === 'ping' || attr === 'background' || attr === 'poster' || attr === 'data' || attr === 'cite' || attr === 'action') return '';
    if ((attr === 'href' || attr === 'src') && rawVal !== undefined) {
      const quoted = rawVal.startsWith('"') || rawVal.startsWith("'");
      const value = quoted ? rawVal.slice(1, -1) : rawVal;
      if (!urlAllowed(value, attr)) return ` ${attr}="#"`;
    }
    return whole;
  });
}
function sanitizeCmsHtml(html) {
  if (typeof html !== 'string') return html;
  let out = html.replace(/<!--[\s\S]*?-->/g, '');
  // Repeat: nested/malformed markup can reassemble a dangerous tag once
  // an inner one is removed (e.g. <scr<script>ipt>).
  for (let i = 0; i < 3; i++) {
    const next = out.replace(DANGEROUS_PAIRED, '').replace(DANGEROUS_SINGLE, '');
    if (next === out) break;
    out = next;
  }
  return out.replace(/<[^>]*>/g, cleanTag);
}
function safeHttpUrl(v) {
  const u = typeof v === 'string' ? v.trim().slice(0, 600) : '';
  return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : '';
}
function sanitizeCmsDeep(v) {
  if (Array.isArray(v)) return v.map(sanitizeCmsDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, val] of Object.entries(v)) {
      if (k === 'bodyHtml' || k === 'neighborhoodsHtml' || k === 'welcomeHtml') o[k] = sanitizeCmsHtml(val);
      else if (k === 'hoaUrl') o[k] = safeHttpUrl(val);
      else o[k] = sanitizeCmsDeep(val);
    }
    return o;
  }
  return v;
}
module.exports = { sanitizeCmsHtml, sanitizeCmsDeep, safeHttpUrl };
