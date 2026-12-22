'use strict';
// Word-boundary excerpt: blog excerpts
// were slice(0,220), truncating mid-word with no ellipsis. Cut at the
// last word boundary within the limit and append … only when truncated.
function excerpt(body, max = 220) {
  const text = String(body || '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const atWord = cut.replace(/\s+\S*$/, '').replace(/[\s,;:]+$/, '');
  return (atWord || cut.trim()) + '…';
}
module.exports = { excerpt };
