'use strict';
/*
 * IndexNow. Bing, and the assistants that search
 * through it, learn about changed pages in minutes when a site tells
 * them, instead of whenever they next crawl. Off until INDEXNOW_KEY is
 * set: it's a request to an outside service, so the owner turns it on.
 * It sends page addresses only, never visitor or lead data.
 */
const KEY_RE = /^[A-Za-z0-9-]{8,128}$/;
function key() { const k = String(process.env.INDEXNOW_KEY || '').trim(); return KEY_RE.test(k) ? k : ''; }

async function submit(siteUrl, routes) {
  const k = key();
  const urls = [...new Set(routes || [])].map((r) => siteUrl + r).slice(0, 10000);
  if (!k || !urls.length || !/^https:\/\//.test(siteUrl)) return { sent: 0 };
  try {
    const r = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: new URL(siteUrl).host, key: k, keyLocation: `${siteUrl}/${k}.txt`, urlList: urls }),
      signal: AbortSignal.timeout(10000),
    });
    console.log(`[indexnow] ${urls.length} URL(s): HTTP ${r.status}`);
    return { sent: urls.length, status: r.status };
  } catch (e) {
    console.error('[indexnow] not delivered:', e && e.message);
    return { sent: 0, error: true };
  }
}
module.exports = { key, submit };
