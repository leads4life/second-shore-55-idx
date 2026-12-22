'use strict';
/* Small pure helpers for the lead-notification features (hot-lead alerts,
   speed-to-lead first touch). Kept separate so the time-window logic can be
   unit-tested without booting the server. */

// Current time, honoring an optional test clock override (APP_NOW_OVERRIDE,
// an ISO timestamp). Used only by the notification paths so tests can verify
// the 09:00–21:30 America/New_York window and the 24h hot-alert throttle
// deterministically. Leave unset in production.
function nowMs() {
  const o = process.env.APP_NOW_OVERRIDE;
  if (o) {
    const t = Date.parse(o);
    if (Number.isFinite(t)) return t;
  }
  return Date.now();
}

// Hour/minute of a timestamp in America/New_York.
function etParts(ms) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false });
  const parts = fmt.formatToParts(new Date(ms));
  let hour = 0, minute = 0;
  for (const p of parts) {
    if (p.type === 'hour') hour = Number(p.value) % 24;
    if (p.type === 'minute') minute = Number(p.value);
  }
  return { hour, minute };
}

// Speed-to-lead window: 09:00 through 21:30 Eastern, inclusive.
function inSpeedWindow(ms) {
  const { hour, minute } = etParts(ms == null ? nowMs() : ms);
  const t = hour * 60 + minute;
  return t >= 9 * 60 && t <= 21 * 60 + 30;
}

module.exports = { nowMs, etParts, inSpeedWindow };
