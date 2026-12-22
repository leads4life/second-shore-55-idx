'use strict';
/* Joy's AI decipher layer (Meta Model API, OpenAI-compatible chat
   completions). DORMANT FOR SEARCH:
   parseCriteriaWithAi is NOT invoked from any search or Marina path — the
   search + Marina workflow is structured pills / structured form choices
   only, no AI / LLM parsing, until the owner explicitly lifts the rule (see
   docs/no-ai-search-2026-10-27.md). This file is retained only for
   non-search admin uses (content drafting, connection test). When it was
   live, the deterministic parser in lib/assistant.js always ran first;
   the AI returned STRUCTURED CRITERIA JSON ONLY — it never built links
   or prices; the site's own builder constructed every URL from the
   parsed criteria.

   The API key lives only in the site Configuration (dashboard), server-side.
   It is masked in every response and never rendered back to a page.
   "Secret key is required": when a feature is toggled ON with no key saved,
   the dashboard shows that notice (and only then). */
const https = require('node:https');
const { KNOWN_FEATURES } = require('./spark');

const DEFAULT_BASE = 'https://api.meta.ai/v1';

function aiState(cfg) {
  const a = (cfg && cfg.ai) || {};
  const hasKey = !!a.apiKey;
  return {
    enabled: !!a.enabled,
    hasKey,
    configured: !!a.enabled && hasKey,
    // The dashboard notice condition: feature ON, no key saved.
    keyRequired: !!a.enabled && !hasKey,
    model: a.model || '',
    baseUrl: (a.baseUrl || DEFAULT_BASE).replace(/\/+$/, '')
  };
}

function chatCompletion(cfg, messages, { maxTokens = 500, temperature = 0.1 } = {}) {
  const a = (cfg && cfg.ai) || {};
  const st = aiState(cfg);
  if (!st.hasKey) return Promise.reject(new Error('Secret key is required — add the Meta Model API key in Configuration → Marina AI before using AI features.'));
  if (!st.enabled) return Promise.reject(new Error('AI features are switched off in Configuration → Marina AI.'));
  const base = new URL(st.baseUrl);
  const payload = JSON.stringify({ model: st.model || undefined, messages, max_tokens: maxTokens, temperature });
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: base.hostname,
      port: base.port || 443,
      path: (base.pathname.replace(/\/$/, '')) + '/chat/completions',
      method: 'POST',
      headers: { Authorization: 'Bearer ' + a.apiKey, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(data || '{}'); } catch { /* surface status below */ }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          const text = parsed.choices && parsed.choices[0] && parsed.choices[0].message ? String(parsed.choices[0].message.content || '') : '';
          resolve({ text, model: parsed.model || st.model || '' });
        } else {
          const msg = (parsed.error && (parsed.error.message || parsed.error.type)) || data.slice(0, 240);
          reject(new Error('Meta Model API ' + res.statusCode + ': ' + msg));
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(new Error('Meta Model API timeout')); });
    req.write(payload);
    req.end();
  });
}

const CRITERIA_SYSTEM = [
  'You extract real-estate search criteria from one messy visitor message.',
  'Reply with ONE JSON object and nothing else. Keys you may use:',
  'city (string), zip (5-digit string), beds (number), baths (number),',
  'minPrice (number, dollars), maxPrice (number, dollars),',
  'features (array, only from: pool, waterfront, garage, nohoa, hoa, newconstruction, gated),',
  'type (one of: Residential, Condominium, Townhouse, Land, Multi Family).',
  'Omit anything the message does not clearly state. No prose, no markdown.'
].join(' ');

function sanitizeCriteria(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  if (typeof raw.city === 'string' && raw.city.trim()) out.city = raw.city.trim().slice(0, 60);
  if (raw.zip != null && /^\d{5}$/.test(String(raw.zip))) out.zip = String(raw.zip);
  for (const k of ['beds', 'baths']) if (Number(raw[k]) > 0 && Number(raw[k]) <= 12) out[k] = Number(raw[k]);
  for (const k of ['minPrice', 'maxPrice']) if (Number(raw[k]) > 0) out[k] = Math.round(Number(raw[k]));
  if (Array.isArray(raw.features)) {
    const f = raw.features.map((x) => String(x).toLowerCase().replace(/\s+/g, '')).filter((x) => KNOWN_FEATURES.includes(x));
    if (f.length) out.features = f;
  }
  if (typeof raw.type === 'string' && raw.type.trim()) out.type = raw.type.trim().slice(0, 40);
  return Object.keys(out).length ? out : null;
}

/* Extract structured criteria from unstructured text. Resolves null when the
   model returns nothing usable; rejects with the real API error otherwise. */
async function parseCriteriaWithAi(cfg, text) {
  const { text: out } = await chatCompletion(cfg, [
    { role: 'system', content: CRITERIA_SYSTEM },
    { role: 'user', content: String(text || '').slice(0, 1000) }
  ], { maxTokens: 300 });
  const m = out.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return sanitizeCriteria(JSON.parse(m[0])); } catch { return null; }
}

async function draftTextWithAi(cfg, instructions) {
  const { text } = await chatCompletion(cfg, [
    { role: 'system', content: 'You draft website copy for a brokerage that works only with 55+ communities in South Florida. Say "55+ community", never "adults only" or "no children". Plain, concrete, local prose. No hype words (no "nestled", "vibrant", "boasts", "stunning", "premier", "in the heart of"). Return only the draft text.' },
    { role: 'user', content: String(instructions || '').slice(0, 2000) }
  ], { maxTokens: 900, temperature: 0.4 });
  return text.trim();
}

async function testConnection(cfg) {
  const r = await chatCompletion(cfg, [{ role: 'user', content: 'Reply with the single word: OK' }], { maxTokens: 8 });
  return { ok: true, model: r.model || '', reply: r.text.slice(0, 40) };
}

module.exports = { aiState, parseCriteriaWithAi, draftTextWithAi, testConnection, DEFAULT_BASE };
