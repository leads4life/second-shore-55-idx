import { useEffect, useRef, useState } from 'react';
import { getMe, registerVisitor } from './api';
import { BRAND } from './types';

// Registration intent gating: saving a
// search or favoriting a home completes immediately in My Portal on this
// browser, then — once per session, unregistered visitors only — we offer
// registration so it ties to their account. "Continue Searching" always
// dismisses; this is never a hard wall and never replaces the existing
// registration-after-2-views gate on listing detail.
type Intent = 'favorite' | 'save-search';
const DISMISS_KEY = 'idx.intentGate.dismissed';

export function IntentGateHost() {
  const [intent, setIntent] = useState<Intent | null>(null);
  const [name, setName] = useState(''); const [email, setEmail] = useState('');
  const [phone, setPhone] = useState(''); const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState(false);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const onIntent = async (e: Event) => {
      const action = ((e as CustomEvent).detail || {}).action as Intent;
      if (action !== 'favorite' && action !== 'save-search') return;
      try { if (sessionStorage.getItem(DISMISS_KEY)) return; } catch { /* storage unavailable */ }
      if (window.location.pathname.startsWith('/portal')) return;
      try {
        const me = await getMe();
        if (me.registered) return;
      } catch { return; }
      setErr(''); setDone(false); setIntent(action);
    };
    window.addEventListener('idx:intent-register', onIntent);
    return () => window.removeEventListener('idx:intent-register', onIntent);
  }, []);
  useEffect(() => { if (intent) closeRef.current?.focus(); }, [intent]);
  useEffect(() => {
    if (!intent) return;
    const fn = (e: KeyboardEvent) => { if (e.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [intent]);

  const dismiss = () => {
    try { sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* ignore */ }
    setIntent(null);
  };
  if (!intent) return null;
  const what = intent === 'favorite' ? 'favorite' : 'saved search';
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    if (!name.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) { setErr('Please enter your name and a valid email address.'); return; }
    if (!consent) { setErr('Please check the consent box so an agent may contact you about homes.'); return; }
    setBusy(true);
    try {
      await registerVisitor({ name: name.trim(), email: email.trim(), phone: phone.trim(), method: intent === 'favorite' ? 'Favorite' : 'Saved search', ref: 'intent-' + intent, consent });
      setDone(true);
    } catch { setErr('Registration could not be completed right now — your ' + what + ' is still saved in My Portal on this browser.'); }
    setBusy(false);
  };
  return (
    <div className="regModalOverlay" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) dismiss(); }}>
      <div className="regModal" role="dialog" aria-modal="true" aria-label={`Register to keep your ${what}`}>
        <button ref={closeRef} type="button" className="regModalClose" aria-label="Close registration" onClick={dismiss}>×</button>
        {done ? (<>
          <h2>You’re registered</h2>
          <p>Your {what} is tied to your account. Find it anytime in <a href="/portal" onClick={dismiss}>My Portal</a>.</p>
          <p><button type="button" className="btn" onClick={dismiss}>Continue Searching</button></p>
        </>) : (<>
          <h2>Keep your {what}</h2>
          <p>Saved in My Portal on this browser. Register free so your favorites and saved searches stay tied to you — and so alerts can reach you when email alerts are on.</p>
          <form className="contactForm" onSubmit={submit}>
            <label>Name * <input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
            <label>Email * <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" /></label>
            <label>Phone (optional) <input value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" inputMode="tel" /></label>
            <label className="consentField"><input type="checkbox" required checked={consent} onChange={(e) => setConsent(e.target.checked)} /> I agree an agent may contact me about homes. *</label>
            <div className="fullField"><button className="btn" type="submit" disabled={busy}>{busy ? 'Registering…' : 'Register free'}</button></div>
            {err && <p className="fullField formError" role="alert">{err}</p>}
          </form>
          <p><button type="button" className="btn ghost" onClick={dismiss}>Continue Searching</button></p>
          <p className="meta">Prefer not to register online? Call or text <a href={BRAND.tel}>{BRAND.phone}</a>. Already have an account? <a href="/portal" onClick={dismiss}>Sign in</a>.</p>
        </>)}
      </div>
    </div>
  );
}
