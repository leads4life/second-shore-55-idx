'use strict';
/* Visitor wording shared by the page files Google reads and the React
   app. Both read lib/site-copy.json, so the two can't drift apart. */
const COPY = require('./site-copy.json');
function t(key, vars) {
  if (!(key in COPY)) throw new Error('no wording for ' + key);
  return COPY[key].replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] !== undefined ? String(vars[k]) : m));
}
module.exports = { t, COPY };
