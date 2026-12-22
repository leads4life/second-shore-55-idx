'use strict';
/* Twilio SMS plumbing (the hosted site's texting channel). Credentials live
   ONLY in the site Configuration (dashboard) — the auth token is stored on
   the server, masked in every API response, and never rendered back. When
   Twilio is enabled but incompletely configured, callers log the alert as
   "pending" instead of faking a send. */
const https = require('node:https');

function twilioState(cfg) {
  const t = (cfg && cfg.twilio) || {};
  const configured = !!(t.accountSid && t.authToken && t.fromNumber);
  return { enabled: !!t.enabled, configured, ready: !!t.enabled && configured, fromNumber: t.fromNumber || '' };
}

function sendSms(cfg, to, body) {
  const t = (cfg && cfg.twilio) || {};
  const st = twilioState(cfg);
  if (!st.ready) return Promise.reject(new Error(st.enabled ? 'Twilio is enabled but not fully configured (Account SID, auth token, and From number are required)' : 'Twilio is not enabled'));
  const dest = String(to || '').replace(/[^\d+]/g, '');
  if (dest.length < 10) return Promise.reject(new Error('Destination phone number looks invalid'));
  const toNorm = dest.startsWith('+') ? dest : '+1' + dest.replace(/^1(?=\d{10}$)/, '');
  const form = new URLSearchParams({ To: toNorm, From: t.fromNumber, Body: String(body || '').slice(0, 1500) }).toString();
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.twilio.com',
      path: '/2010-04-01/Accounts/' + encodeURIComponent(t.accountSid) + '/Messages.json',
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(t.accountSid + ':' + t.authToken).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(form)
      }
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(data || '{}'); } catch { /* keep raw status */ }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve({ sid: parsed.sid || '', status: parsed.status || 'queued' });
        else reject(new Error('Twilio ' + res.statusCode + ': ' + (parsed.message || data.slice(0, 200))));
      });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => { req.destroy(new Error('Twilio request timeout')); });
    req.write(form);
    req.end();
  });
}

module.exports = { twilioState, sendSms };
