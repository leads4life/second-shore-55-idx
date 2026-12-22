import { useEffect, useState } from 'react';
import { BRAND } from './types';
import { navigateTo } from './router';

// Portal account panel. Accounts are optional: browsing,
// favorites and saved searches keep working from the visitor cookie.
// Creating one, or signing in, is what carries that history to another
// phone or browser — the server stitches this browser's anonymous
// activity into the account at sign-in. Password reset by email stays
// honest about being inert until SMTP is configured.

interface AlertPrefs { emailAlerts: boolean; smsAlerts: boolean; priceChanges: boolean; newListings: boolean }
interface Profile { name: string; email: string; phone: string; alertPrefs: AlertPrefs }

async function call(path: string, body?: unknown): Promise<{ status: number; data: Record<string, any> }> {
  const r = await fetch(path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  let data: Record<string, any> = {};
  try { data = await r.json(); } catch { /* keep status */ }
  return { status: r.status, data };
}

export function PortalAccount({ onIdentityChange }: { onIdentityChange: () => void }) {
  const [account, setAccount] = useState<{ email: string } | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [mode, setMode] = useState<'signin' | 'signup' | 'reset'>('signin');
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '', consent: false });
  const [pw, setPw] = useState({ current: '', next: '' });
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const resetToken = new URLSearchParams(window.location.search).get('reset') || '';

  const load = async () => {
    const [me, portal] = await Promise.all([call('/api/auth/me'), call('/api/portal')]);
    setAccount(me.data.signedIn ? me.data.account : null);
    const known = (portal.data.profile || null) as Profile | null;
    setProfile(known);
    // Someone who already registered needs a password, not a sign-in box
    // that would reject them, and we already have their details.
    if (!me.data.signedIn && known && !loaded) {
      setMode('signup');
      setForm((f) => ({ ...f, name: f.name || known.name || '', email: f.email || known.email || '', phone: f.phone || known.phone || '' }));
    }
    setLoaded(true);
  };
  useEffect(() => { load().catch(() => setLoaded(true)); }, []);

  const run = async (fn: () => Promise<{ status: number; data: Record<string, any> }>, done: string) => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const { status, data } = await fn();
      if (status >= 200 && status < 300 && data.ok !== false) {
        setMsg(data.message || done);
        await load();
        onIdentityChange();
        return true;
      }
      setErr(data.error || 'That didn\'t work — please try again.');
      return false;
    } catch { setErr('That didn\'t work — please check your connection and try again.'); return false; }
    finally { setBusy(false); }
  };

  // Hold the box's place, so the lists below don't jump when it arrives.
  if (!loaded) return <section className="portalAccount portalAccountWait" aria-busy="true"><h2>Your portal account</h2><p className="subNote" role="status">Checking whether you're signed in…</p></section>;

  if (resetToken && !account) {
    return (
      <section className="portalAccount"><h2>Choose a new password</h2>
        <form onSubmit={async (e) => { e.preventDefault(); if (await run(() => call('/api/auth/reset', { token: resetToken, newPassword: pw.next }), 'Password changed — you\'re signed in.')) navigateTo('/portal'); }}>
          <label>New password (8+ characters) <input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required /></label>
          <button className="btn" type="submit" disabled={busy}>Set password</button>
        </form>
        {err && <p className="formError" role="alert">{err}</p>}{msg && <p role="status">{msg}</p>}
      </section>
    );
  }

  if (!account) {
    return (
      <section className="portalAccount"><h2>{profile ? 'Keep this portal on every device' : 'Your portal account'}</h2>
        <p className="subNote">Right now your favorites and saved searches live in this browser only. {profile ? 'Add a password and ' : 'Create an account and '}they'll follow you to your phone or another computer — everything you've already viewed and saved here comes with you.</p>
        <div role="tablist" aria-label="Account">
          {(['signin', 'signup', 'reset'] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={`btn ghost${mode === m ? ' viewOn' : ''}`} onClick={() => { setMode(m); setErr(''); setMsg(''); }}>
              {m === 'signin' ? 'Sign in' : m === 'signup' ? 'Create account' : 'Forgot password'}
            </button>
          ))}
        </div>
        {mode === 'reset' ? (
          <form onSubmit={(e) => { e.preventDefault(); run(() => call('/api/auth/reset-request', { email: form.email }), 'If an account uses that email, a reset link is on its way.'); }}>
            <label>Email <input type="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
            <button className="btn" type="submit" disabled={busy}>Email me a reset link</button>
          </form>
        ) : (
          <form onSubmit={(e) => {
            e.preventDefault();
            run(() => call(mode === 'signin' ? '/api/auth/signin' : '/api/auth/signup',
              mode === 'signin' ? { email: form.email, password: form.password } : form),
              mode === 'signin' ? 'Welcome back — your saved homes are below.' : 'Account created — your portal now follows you.');
          }}>
            {mode === 'signup' && <label>Name <input autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>}
            <label>Email <input type="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
            {mode === 'signup' && <label>Phone (optional) <input type="tel" autoComplete="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>}
            <label>Password {mode === 'signup' && '(8+ characters)'} <input type="password" autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
            {mode === 'signup' && <label className="consentField"><input type="checkbox" required checked={form.consent} onChange={(e) => setForm({ ...form, consent: e.target.checked })} /><span>By creating an account, you agree to be contacted about homes you're interested in by call, text, or email. *</span></label>}
            <button className="btn" type="submit" disabled={busy}>{mode === 'signin' ? 'Sign in' : 'Create my account'}</button>
          </form>
        )}
        {err && <p className="formError" role="alert">{err}</p>}{msg && <p role="status">{msg}</p>}
      </section>
    );
  }

  const prefs = profile?.alertPrefs || { emailAlerts: true, smsAlerts: false, priceChanges: true, newListings: true };
  const savePrefs = (next: AlertPrefs) => {
    if (profile) setProfile({ ...profile, alertPrefs: next });
    run(() => call('/api/portal/profile', { alertPrefs: next }), 'Alert preferences saved.');
  };
  return (
    <section className="portalAccount"><h2>Your account</h2>
      <p className="subNote">Signed in as <strong>{account.email}</strong>. Your favorites, saved searches, and history follow you on any device where you sign in.</p>
      {profile && (
        <form onSubmit={(e) => { e.preventDefault(); run(() => call('/api/portal/profile', { name: profile.name, phone: profile.phone }), 'Profile saved.'); }}>
          <label>Name <input autoComplete="name" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} /></label>
          <label>Phone <input type="tel" autoComplete="tel" value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} /></label>
          <button className="btn ghost" type="submit" disabled={busy}>Save profile</button>
        </form>
      )}
      <h3>Alert preferences</h3>
      <p className="subNote">These are your choices on file. Email and text alerts only go out once {BRAND.shortName} finishes email/text setup — nothing sends before then.</p>
      {([['emailAlerts', 'Email me about my saved searches'], ['smsAlerts', 'Text me about my saved searches'], ['newListings', 'Include new listings'], ['priceChanges', 'Include price and status changes']] as Array<[keyof AlertPrefs, string]>).map(([k, label]) => (
        <label key={k} style={{ display: 'block' }}><input type="checkbox" checked={prefs[k]} onChange={(e) => savePrefs({ ...prefs, [k]: e.target.checked })} /> {label}</label>
      ))}
      <h3>Password</h3>
      <form onSubmit={(e) => { e.preventDefault(); run(() => call('/api/auth/password', { currentPassword: pw.current, newPassword: pw.next }), 'Password changed. Other devices were signed out.'); setPw({ current: '', next: '' }); }}>
        <label>Current password <input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required /></label>
        <label>New password (8+ characters) <input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required /></label>
        <button className="btn ghost" type="submit" disabled={busy}>Change password</button>
      </form>
      <p><button className="btn ghost" type="button" disabled={busy} onClick={() => run(() => call('/api/auth/signout', {}), 'Signed out.')}>Sign out</button></p>
      {err && <p className="formError" role="alert">{err}</p>}{msg && <p role="status">{msg}</p>}
    </section>
  );
}
