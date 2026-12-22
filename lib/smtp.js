'use strict';

/**
 * Minimal zero-dependency SMTP client (Node standard library only).
 *
 * Exports: async sendMail(smtpCfg, msg)
 *   smtpCfg = { host, port, encryption: 'ssl'|'starttls'|'none',
 *               username, password, fromName, fromEmail, replyTo }
 *   msg     = { to, subject, html, text }   (replyTo may also be set on msg)
 */

const net = require('node:net');
const tls = require('node:tls');
const os = require('node:os');

const TIMEOUT_MS = 15000;

function sanitizeHeader(value) {
  return String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
}

function extractAddress(value) {
  const v = sanitizeHeader(value);
  const m = /<([^<>]+)>/.exec(v);
  return (m ? m[1] : v).trim();
}

function encodeHeader(value) {
  const v = sanitizeHeader(value);
  if (/[^\x00-\x7F]/.test(v)) {
    return '=?UTF-8?B?' + Buffer.from(v, 'utf8').toString('base64') + '?=';
  }
  return v;
}

function formatFrom(smtpCfg) {
  const email = extractAddress(smtpCfg.fromEmail);
  const name = sanitizeHeader(smtpCfg.fromName);
  if (!name) return email;
  if (/[^\x00-\x7F]/.test(name)) return encodeHeader(name) + ' <' + email + '>';
  return '"' + name.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '" <' + email + '>';
}

function localHostname() {
  try {
    const h = os.hostname();
    if (h && /^[A-Za-z0-9.-]+$/.test(h)) return h;
  } catch (_) { /* fall through */ }
  return 'localhost';
}

/**
 * Line-oriented SMTP reply reader over a (possibly upgraded) socket.
 * Handles multiline replies: lines "250-..." continue until "250 ...".
 */
class SmtpSession {
  constructor() {
    this.socket = null;
    this.buffer = '';
    this.lines = [];
    this.queued = [];
    this.waiter = null;
    this.error = null;
  }

  attach(socket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.setTimeout(TIMEOUT_MS);
    socket.on('timeout', () => {
      const err = new Error('SMTP connection timed out after ' + TIMEOUT_MS + 'ms');
      this._fail(err);
      socket.destroy();
    });
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', (err) => {
      this._fail(new Error('SMTP socket error: ' + err.message));
    });
    socket.on('close', () => {
      if (this.waiter) this._fail(new Error('SMTP connection closed unexpectedly'));
    });
  }

  detach() {
    const socket = this.socket;
    if (!socket) return null;
    socket.removeAllListeners('data');
    socket.removeAllListeners('error');
    socket.removeAllListeners('close');
    socket.removeAllListeners('timeout');
    socket.setTimeout(0);
    this.socket = null;
    this.buffer = '';
    this.lines = [];
    return socket;
  }

  _fail(err) {
    this.error = err;
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter.reject(err);
    }
  }

  _onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      this._onLine(line);
    }
  }

  _onLine(line) {
    this.lines.push(line);
    const m = /^(\d{3})(?:([ -])|$)/.exec(line);
    if (!m) return;
    if (m[2] === '-') return; // multiline reply, keep reading
    const reply = {
      code: parseInt(m[1], 10),
      text: this.lines.join('\n'),
      lines: this.lines.slice(),
    };
    this.lines = [];
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter.resolve(reply);
    } else {
      this.queued.push(reply);
    }
  }

  readReply() {
    if (this.queued.length) return Promise.resolve(this.queued.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  async expect(expected, label) {
    const reply = await this.readReply();
    if (!expected.includes(reply.code)) {
      throw new Error(
        'SMTP ' + label + ' failed: expected ' + expected.join(' or ') +
        ', got ' + reply.code + ': ' + reply.text
      );
    }
    return reply;
  }

  async command(command, expected, label) {
    if (!this.socket || this.socket.destroyed) {
      throw new Error('SMTP ' + label + ' failed: connection is not open');
    }
    // Register the waiter BEFORE writing so a fast reply is never missed.
    const replyPromise = this.readReply();
    this.socket.write(command + '\r\n', 'utf8', (err) => {
      if (err) this._fail(new Error('SMTP socket write error: ' + err.message));
    });
    const reply = await replyPromise;
    if (!expected.includes(reply.code)) {
      // NOTE: never echo the command itself here — for AUTH steps it would
      // leak base64 credentials into logs. `label` is a safe step name.
      throw new Error(
        'SMTP ' + label + ' failed: expected ' + expected.join(' or ') +
        ', got ' + reply.code + ': ' + reply.text
      );
    }
    return reply;
  }

  writeRaw(raw) {
    if (!this.socket || this.socket.destroyed) {
      throw new Error('SMTP DATA failed: connection is not open');
    }
    this.socket.write(raw, 'utf8');
  }

  destroy() {
    if (this.socket) {
      try { this.socket.destroy(); } catch (_) { /* already gone */ }
      this.socket = null;
    }
  }
}

function connectPlain(host, port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    socket.setTimeout(TIMEOUT_MS, () => {
      socket.destroy(new Error('SMTP connect timed out after ' + TIMEOUT_MS + 'ms'));
    });
    socket.once('connect', () => {
      socket.removeAllListeners('error');
      socket.setTimeout(0);
      resolve(socket);
    });
    socket.once('error', (err) => {
      reject(new Error('SMTP connect to ' + host + ':' + port + ' failed: ' + err.message));
    });
  });
}

function connectTls(host, port, existingSocket) {
  const options = existingSocket
    ? { socket: existingSocket, host, servername: host }
    : { host, port, servername: host };
  return new Promise((resolve, reject) => {
    const socket = tls.connect(options, () => {
      socket.removeAllListeners('error');
      socket.setTimeout(0);
      resolve(socket);
    });
    if (!existingSocket) {
      socket.setTimeout(TIMEOUT_MS, () => {
        socket.destroy(new Error('SMTP TLS connect timed out after ' + TIMEOUT_MS + 'ms'));
      });
    }
    socket.once('error', (err) => {
      reject(new Error('SMTP TLS connection to ' + host + ' failed: ' + err.message));
    });
  });
}

function buildMessage(smtpCfg, msg) {
  const to = sanitizeHeader(msg.to);
  const subject = encodeHeader(msg.subject || '');
  const replyTo = sanitizeHeader(msg.replyTo || smtpCfg.replyTo || '');
  const text = msg.text != null ? String(msg.text) : '';
  const html = msg.html != null ? String(msg.html) : '';

  const headers = [];
  headers.push('From: ' + formatFrom(smtpCfg));
  headers.push('To: ' + to);
  if (replyTo) headers.push('Reply-To: ' + replyTo);
  headers.push('Subject: ' + subject);
  headers.push('Date: ' + new Date().toUTCString());
  headers.push('MIME-Version: 1.0');

  let body;
  if (text && html) {
    const boundary =
      '----=_SecondShore_' + Date.now().toString(36) + '_' +
      Math.floor(Math.random() * 0xffffffff).toString(36);
    headers.push('Content-Type: multipart/alternative; boundary="' + boundary + '"');
    body = [
      '--' + boundary,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
      '--' + boundary,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      html.replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
      '--' + boundary + '--',
      '',
    ].join('\n');
  } else if (html) {
    headers.push('Content-Type: text/html; charset=utf-8');
    headers.push('Content-Transfer-Encoding: 8bit');
    body = html.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  } else {
    headers.push('Content-Type: text/plain; charset=utf-8');
    headers.push('Content-Transfer-Encoding: 8bit');
    body = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  const raw = headers.join('\n') + '\n\n' + body;
  // Dot-stuffing: any line beginning with '.' gets an extra '.' prepended,
  // and all line endings become CRLF.
  const stuffed = raw
    .split('\n')
    .map((line) => (line.startsWith('.') ? '.' + line : line))
    .join('\r\n');
  return stuffed.endsWith('\r\n') ? stuffed + '.\r\n' : stuffed + '\r\n.\r\n';
}

async function ehlo(session) {
  try {
    await session.command('EHLO ' + localHostname(), [250], 'EHLO');
  } catch (_) {
    await session.command('HELO ' + localHostname(), [250], 'HELO');
  }
}

async function sendMail(smtpCfg, msg) {
  if (!smtpCfg || typeof smtpCfg !== 'object') {
    throw new Error('sendMail: smtp config is missing');
  }
  if (!msg || typeof msg !== 'object') {
    throw new Error('sendMail: message is missing');
  }
  const host = sanitizeHeader(smtpCfg.host);
  if (!host) throw new Error('sendMail: smtp host is not configured');
  const encryption = String(smtpCfg.encryption || 'none').toLowerCase();
  if (!['ssl', 'starttls', 'none'].includes(encryption)) {
    throw new Error('sendMail: unsupported smtp encryption "' + encryption + '"');
  }
  const port = Number(smtpCfg.port) || (encryption === 'ssl' ? 465 : encryption === 'starttls' ? 587 : 25);
  const fromEmail = extractAddress(smtpCfg.fromEmail);
  if (!fromEmail) throw new Error('sendMail: smtp fromEmail is not configured');
  const toAddress = extractAddress(msg.to);
  if (!toAddress) throw new Error('sendMail: message "to" address is missing');
  if (msg.html == null && msg.text == null) {
    throw new Error('sendMail: message has neither text nor html body');
  }

  const session = new SmtpSession();
  let delivered = false;
  try {
    // 1. Connect (implicit TLS for 'ssl', plain otherwise).
    const socket = encryption === 'ssl'
      ? await connectTls(host, port)
      : await connectPlain(host, port);
    session.attach(socket);

    // 2. Server greeting.
    await session.expect([220], 'greeting');

    // 3. EHLO, upgrading first when STARTTLS is requested.
    await ehlo(session);
    if (encryption === 'starttls') {
      await session.command('STARTTLS', [220], 'STARTTLS');
      const plain = session.detach();
      const secure = await connectTls(host, port, plain);
      session.attach(secure);
      await ehlo(session);
    }

    // 4. AUTH LOGIN when a username is configured.
    if (smtpCfg.username) {
      await session.command('AUTH LOGIN', [334], 'AUTH LOGIN');
      await session.command(
        Buffer.from(String(smtpCfg.username), 'utf8').toString('base64'),
        [334],
        'AUTH username'
      );
      await session.command(
        Buffer.from(String(smtpCfg.password || ''), 'utf8').toString('base64'),
        [235],
        'AUTH password'
      );
    }

    // 5. Envelope.
    await session.command('MAIL FROM:<' + fromEmail + '>', [250], 'MAIL FROM');
    await session.command('RCPT TO:<' + toAddress + '>', [250, 251], 'RCPT TO');

    // 6. Message data.
    await session.command('DATA', [354], 'DATA');
    const dataPromise = session.readReply();
    session.writeRaw(buildMessage(smtpCfg, msg));
    const dataReply = await dataPromise;
    if (dataReply.code !== 250) {
      throw new Error(
        'SMTP DATA failed: expected 250, got ' + dataReply.code + ': ' + dataReply.text
      );
    }
    delivered = true;

    // 7. Polite close; a QUIT failure after delivery is not an error.
    try {
      await session.command('QUIT', [221, 250], 'QUIT');
    } catch (_) { /* message already accepted */ }
    return { ok: true, code: dataReply.code, response: dataReply.text };
  } finally {
    if (!delivered && session.socket) {
      try { session.socket.end(); } catch (_) { /* ignore */ }
    }
    session.destroy();
  }
}

module.exports = { sendMail };
module.exports.sendMail = sendMail;
