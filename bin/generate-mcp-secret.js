#!/usr/bin/env node
'use strict';
/* Generate MCP bearer secrets for the Lightsail server.
   Run ON the server at deploy time, once, by the owner:
     node bin/generate-mcp-secret.js
   It prints the secrets to stdout ONLY. It writes nothing to any file,
   and nothing here is ever committed, emailed, or pasted into chat.
   Copy the output into /opt/second-shore/.env as MCP_SECRET (and
   optionally MCP_READ_SECRET), then restart the service. The write
   secret grants read + content-write; the read secret grants reads only.
   Keep the write secret in Muse's Secure Vault for scheduled jobs. */
const crypto = require('node:crypto');
const b64url = (n) => crypto.randomBytes(n).toString('base64url');
console.log('MCP_SECRET=' + b64url(32));
console.log('MCP_READ_SECRET=' + b64url(32));
console.log('# Put these lines in /opt/second-shore/.env, then: sudo systemctl restart second-shore');
console.log('# MCP_ALLOW_ADMIN=0  (leave 0 unless the owner explicitly enables admin tools over MCP)');
