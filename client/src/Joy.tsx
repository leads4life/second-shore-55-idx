import { navigateTo } from './router';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { City, SearchParams } from './types';
import { BRAND } from './types';
import { EMPTY_SEARCH } from './types';
import { getMe, joySearch, joyAiStatus, saveSearch } from './api';

// Marina, the guided search helper. Visitors tap choices and Marina builds
// a search link from them. Rules that must hold:
//  - Search never uses AI. Typed input is a ZIP, a price or a message, and
//    it is not parsed into search criteria.
//  - The floating button is hidden while the panel is open.
//  - Closing the panel clears its timers and stops the attention wiggle.
//  - "New" means listed within 7 days (maxDom=7).
//  - The link preview stays hidden until at least one choice is made.

type Msg = { from: 'bot' | 'user'; text: string };
type Branch = { key: string; label: string; options: string[] };
type Step = { crit: Record<string, string>; idx: number };

const ENTRY_CHOICES = ['Talk to a human', 'Choices', 'Can I type a question?', 'Call ' + BRAND.phone, 'Email us'];
const greeting = () => `Hello, I'm Marina, the ${BRAND.shortName} search helper. Every home I can show you is in a 55+ community. Where should we start?`;

export default function Joy({ cities, liveChat = true, contactForm = true, portalEnabled = true, alertsEnabled = false }: { cities: City[]; liveChat?: boolean; contactForm?: boolean; portalEnabled?: boolean; alertsEnabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [choices, setChoices] = useState<string[]>([]);
  const [onPick, setOnPick] = useState<((v: string) => void) | null>(null);
  const [pillMode, setPillMode] = useState(false);
  const [historyHidden, setHistoryHidden] = useState(false);
  const [dematerializing, setDematerializing] = useState(false);
  // FIX 2: snapshot of how many messages existed when pill mode started.
  const [historyCut, setHistoryCut] = useState(0);
  const [branchIdx, setBranchIdx] = useState(0);
  const [branchStack, setBranchStack] = useState<Step[]>([]);
  const [crit, setCrit] = useState<Record<string, string>>({});
  const [urlPreview, setUrlPreview] = useState('');
  const [typed, setTyped] = useState('');
  const [awaiting, setAwaiting] = useState<null | 'zip' | 'price'>(null);
  const [registered, setRegistered] = useState<boolean | null>(null);
  const [saveState, setSaveState] = useState<{ msg: string; busy: boolean; savedFor: string }>({ msg: '', busy: false, savedFor: '' });
  // FIX 5 (wiggle): once the user has opened Marina, the attention wiggle stops.
  const [hasInteracted, setHasInteracted] = useState(false);
  // Greeting popup: on home load,
  // Marina shows a greeting card above the floating button. Session-only
  // state: dismissing it, or opening the panel, hides it for the rest of
  // this session (the component stays mounted for the SPA session). It is
  // not an AI message — Joy's AI helper stays dormant.
  const [showGreeting, setShowGreeting] = useState(() => {
    return window.location.pathname === '/';
  });
  // Auto-fade, Oct 29, 2026: the greeting pops in
  // shortly after home load, stays ~6.5s, then fades out on its own (0.5s
  // fade), leaving only the pink button. X dismisses immediately, and
  // "Let's chat" opens the panel — in all cases it never returns this
  // session. Timing is inferred from the video (greeting present at 10s,
  // gone at 11s, no tap visible): pop-in 1.2s after mount, fade starts
  // 6.5s after pop-in, unmount 0.5s later.
  const [greetingReady, setGreetingReady] = useState(false);
  const [greetingFading, setGreetingFading] = useState(false);
  const greetingTimers = useRef<number[]>([]);
  const clearGreetingTimers = () => { greetingTimers.current.forEach((t) => window.clearTimeout(t)); greetingTimers.current = []; };
  useEffect(() => {
    if (!showGreeting) return;
    greetingTimers.current.push(window.setTimeout(() => setGreetingReady(true), 1200));
    greetingTimers.current.push(window.setTimeout(() => setGreetingFading(true), 7700));
    greetingTimers.current.push(window.setTimeout(() => setShowGreeting(false), 8200));
    return () => { clearGreetingTimers(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const logRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const msgsRef = useRef<Msg[]>([]);
  msgsRef.current = msgs;
  // FIX 3b: live crit ref — the features branch stays on the same step
  // for multi-select, so its onPick closure must NOT reuse the stale
  // crit snapshot from renderBranch time (that bug wiped earlier feature
  // picks when a later feature was tapped).
  const critRef = useRef<Record<string, string>>({});
  critRef.current = crit;

  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [msgs, choices]);
  useEffect(() => () => { if (timerRef.current) window.clearTimeout(timerRef.current); }, []);

  const bot = (text: string) => setMsgs((m) => [...m, { from: 'bot', text }]);
  const entryChoices = ENTRY_CHOICES.filter((choice) =>
    (liveChat || choice !== 'Talk to a human') && (contactForm || choice !== 'Email us'));
  const humanChoices = liveChat ? ['Choices', 'Talk to a human'] : ['Choices'];
  const talkToHuman = () => {
    bot(contactForm
      ? 'Call or text ' + BRAND.phone + ', or leave a note on the contact page and an agent will write back.'
      : 'Call or text ' + BRAND.phone + ' to reach an agent.');
    setChoices(['Back to choices']); setOnPick(() => () => showEntry());
  };
  const showEntry = () => {
    setPillMode(false); setHistoryHidden(false); setDematerializing(false);
    setHistoryCut(0);
    setBranchStack([]); setBranchIdx(0); setCrit({}); setUrlPreview(''); setAwaiting(null);
    setRegistered(null); setSaveState({ msg: '', busy: false, savedFor: '' });
    setMsgs([{ from: 'bot', text: greeting() }]);
    setChoices(entryChoices);
    setOnPick(() => (pick: string) => {
      if (pick === 'Talk to a human') talkToHuman();
      else if (pick === 'Choices') enterPillMode({}, 0);
      else if (pick === 'Can I type a question?') aiDormant();
      else if (pick.startsWith('Call')) window.location.href = BRAND.tel;
      else { setOpen(false); navigateTo('/page/contact'); }
    });
  };
  const aiDormant = async () => {
    // Dormant gate: status only, never an LLM call, never /api/ai/parse.
    await joyAiStatus();
    bot(liveChat
      ? "Typed questions aren't read by a computer here. Tap Choices to search with buttons, or Talk to a human."
      : "Typed questions aren't read by a computer here. Tap Choices to search with buttons.");
    setChoices(humanChoices);
    setOnPick(() => (pick: string) => { if (pick === 'Choices') enterPillMode({}, 0); else talkToHuman(); });
  };
  const branches = (): Branch[] => [
    { key: 'type', label: 'Condo, villa or house?', options: ['Condo', 'Single Family', 'Townhome', 'Any type'] },
    { key: 'city', label: 'Which city?', options: ['Anywhere', ...cities.map((x) => x.name), 'Other city / ZIP…'] },
    { key: 'price', label: 'What price range?', options: ['Any price', 'Under $200k', '$200k–$350k', '$350k–$500k', '$500k–$750k', '$750k+', 'Custom price…'] },
    { key: 'beds', label: 'How many bedrooms?', options: ['Any', '1+', '2+', '3+', '4+', '5+'] },
    { key: 'features', label: 'Any features? (tap more than one, then See homes)', options: ['Golf', 'Waterfront', 'Pool', 'Gated', 'New', 'None'] },
  ];
  const enterPillMode = (c: Record<string, string>, idx: number) => {
    // Dematerialize: past entries fade/shrink/blur over ~480ms, THEN the
    // pill area is the view and history hides. Nothing is deleted — the
    // messages stay in state and "Show chat history" restores them.
    // FIX 2: snapshot the pre-pill message count FIRST, so the branch
    // question added by renderBranch below is never faded/hidden.
    setHistoryCut(msgsRef.current.length);
    setDematerializing(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => { setHistoryHidden(true); setDematerializing(false); }, 480);
    setPillMode(true); setCrit(c); setBranchIdx(idx);
    renderBranch(c, idx);
  };
  const renderBranch = (c: Record<string, string>, idx: number) => {
    const b = branches()[idx];
    if (!b) return;
    setBranchIdx(idx); setCrit(c);
    bot(b.label);
    setChoices(b.options);
    setOnPick(() => (pick: string) => {
      const next = { ...c };
      if (b.key === 'type') {
        if (pick === 'Condo') next.type = 'Condo';
        else if (pick === 'Single Family') next.type = 'SingleFamily';
        else if (pick === 'Townhome') next.type = 'Townhouse';
        else delete next.type;
      } else if (b.key === 'city') {
        if (pick === 'Anywhere') delete next.city;
        else if (pick === 'Other city / ZIP…') {
          // Structured value, not AI: the typed box below collects the ZIP.
          setAwaiting('zip'); setCrit(next);
          bot('Type a ZIP code below (for example 33446) and press Send to search it.');
          setChoices([]); return;
        } else next.city = pick;
      } else if (b.key === 'price') {
        const map: Record<string, [string?, string?]> = {
          'Under $200k': ['', '200000'], '$200k–$350k': ['200000', '350000'],
          '$350k–$500k': ['350000', '500000'], '$500k–$750k': ['500000', '750000'],
          '$750k+': ['750000', ''],
        };
        if (pick === 'Any price') { delete next.minPrice; delete next.maxPrice; }
        else if (pick === 'Custom price…') {
          setAwaiting('price'); setCrit(next);
          bot('Type a price below — one number for a maximum (for example 500000), or a range like 300000-500000 — and press Send. ');
          setChoices([]); return;
        } else if (map[pick]) { const [lo, hi] = map[pick]; lo ? (next.minPrice = lo) : delete next.minPrice; hi ? (next.maxPrice = hi) : delete next.maxPrice; }
      } else if (b.key === 'beds') {
        if (pick === 'Any') delete next.beds; else next.beds = pick.replace('+', '');
      } else if (b.key === 'features') {
        // FIX 3b: build from the LIVE crit, not the stale renderBranch
        // snapshot — otherwise each feature tap wipes the previous taps.
        const next: Record<string, string> = { ...critRef.current };
        if (pick === 'None') { delete next.features; delete next.maxDom; }
        // FIX 3: "New" is NOT a server feature — the search page's New
        // pill means maxDom=7 (listed within 7 days). Sending
        // features=new would be silently dropped by the server.
        else if (pick === 'New') {
          if (next.maxDom === '7') delete next.maxDom; else next.maxDom = '7';
          const s = new Set((next.features || '').split(',').filter(Boolean));
          s.delete('new'); next.features = [...s].join(',');
          if (!next.features) delete next.features;
        } else {
          const s = new Set((next.features || '').split(',').filter(Boolean));
          const f = pick.toLowerCase();
          s.has(f) ? s.delete(f) : s.add(f);
          next.features = [...s].join(',');
          if (!next.features) delete next.features;
        }
        setCrit(next); setUrlPreview(buildUrl(next)); return; // stay on features (multi-select)
      }
      setCrit(next); setUrlPreview(buildUrl(next));
      setBranchStack((prev) => [...prev, { crit: c, idx }]);
      if (idx + 1 < branches().length) renderBranch(next, idx + 1);
      else goSeeHomes(next);
    });
    setUrlPreview(buildUrl(c));
  };
  const goBack = () => {
    // Back: previous pill branch, or the five-choice entry if at the start.
    // Every pill step renders Back (joyControls below); while a typed ZIP/
    // price is pending, Back returns to that question (city/price) instead
    // of skipping past it to the step before.
    if (!pillMode) { showEntry(); return; }
    if (awaiting) { const idx = awaiting === 'zip' ? 1 : 2; setAwaiting(null); renderBranch(crit, idx); return; }
    const prev = branchStack[branchStack.length - 1];
    if (!prev) { showEntry(); return; }
    setBranchStack((s) => s.slice(0, -1));
    setAwaiting(null);
    renderBranch(prev.crit, prev.idx);
  };
  const buildUrl = (c: Record<string, string>): string => {
    const p: SearchParams = { ...EMPTY_SEARCH, ...c };
    const q = new URLSearchParams();
    (Object.entries(p) as [keyof SearchParams, string | boolean][]).forEach(([k, v]) => {
      if (typeof v === 'string' && v) q.set(k, v);
    });
    q.set('sort', 'price-asc');
    return `/search?${q.toString()}`;
  };
  // FIX 4: single-tap finish — build the full-criteria URL, show it in
  // chat, log joy_search, then navigate to Precision Search.
  const goSeeHomes = async (c?: Record<string, string>) => {
    const criteria = c ?? crit;
    const url = buildUrl(criteria);
    setUrlPreview(url);
    bot(`Your search link: ${url}`);
    try { await joySearch(criteria); } catch { /* log failed (feed down in a test harness) — the link still navigates */ }
    setOpen(false);
    navigateTo(url);
  };
  // Finish-step shortcut (queue 4): save the pill criteria through the
  // existing saved-search API. Registration state is checked honestly via
  // /api/me — an unregistered visitor's search is labelled as saved to
  // this browser's portal (the server ties it to the visitor cookie and
  // attaches it to the lead if they register later), never silently
  // presented as an account save. Failures surface in the panel.
  const saveThisSearch = async () => {
    const criteria = { ...EMPTY_SEARCH, ...crit } as SearchParams;
    const key = JSON.stringify(criteria);
    if (saveState.busy || saveState.savedFor === key) return;
    setSaveState((s) => ({ ...s, busy: true, msg: '' }));
    try {
      let reg = registered;
      if (reg === null) { reg = (await getMe()).registered; setRegistered(reg); }
      await saveSearch(criteria, 'Daily', undefined, { intentPrompt: false }); // Daily = preference; effective stays Off while alerts switch off
      setSaveState({ busy: false, savedFor: key, msg: reg
        ? `Saved — find it in My Portal.${alertsEnabled ? '' : ' Email alerts are turned off right now.'}`
        : `Saved to My Portal on this browser — you're not registered yet, so register when viewing homes to tie it to your account.${alertsEnabled ? '' : ' Email alerts are turned off right now.'}` });
    } catch {
      setSaveState((s) => ({ ...s, busy: false, msg: 'That search could not be saved right now — please try again, or use Save this search on the search page.' }));
    }
  };
  // Learn registration state when the finish step is reached, so the
  // button label is honest before it is tapped.
  useEffect(() => {
    if (!pillMode || branchIdx !== 4 || !portalEnabled || registered !== null) return;
    let live = true;
    getMe().then((d) => { if (live) setRegistered(d.registered); }).catch(() => { if (live) setRegistered(false); });
    return () => { live = false; };
  }, [pillMode, branchIdx, portalEnabled, registered]);
  const sendTyped = (e: FormEvent) => {
    e.preventDefault();
    const text = typed.trim();
    if (!text) return;
    // Typed send: the input ALWAYS clears, and the user always gets a reply.
    setTyped('');
    setMsgs((m) => [...m, { from: 'user', text }]);
    if (awaiting === 'zip') {
      const zip = text.replace(/[^0-9]/g, '').slice(0, 5);
      if (!/^\d{5}$/.test(zip)) { bot('That does not look like a 5-digit ZIP — type a ZIP like 33469 and press Send again.'); return; }
      const next = { ...crit, zip }; setAwaiting(null); setCrit(next); setUrlPreview(buildUrl(next));
      bot(`ZIP ${zip} set. Continuing to price…`);
      setBranchStack((prev) => [...prev, { crit, idx: 1 }]);
      renderBranch(next, 2); return;
    }
    if (awaiting === 'price') {
      const m = text.match(/(\d[\d,]*)\s*-\s*(\d[\d,]*)/);
      const next = { ...crit };
      if (m) { next.minPrice = m[1].replace(/,/g, ''); next.maxPrice = m[2].replace(/,/g, ''); }
      else if (/^\d[\d,]*$/.test(text)) { next.maxPrice = text.replace(/,/g, ''); delete next.minPrice; }
      else { bot('Type a price like 500000, or a range like 300000-500000, and press Send again.'); return; }
      setAwaiting(null); setCrit(next); setUrlPreview(buildUrl(next));
      bot(`Price set. Continuing to bedrooms…`);
      setBranchStack((prev) => [...prev, { crit, idx: 2 }]);
      renderBranch(next, 3); return;
    }
    // No structured value pending: acknowledge, do NOT AI-parse, offer paths.
    bot(liveChat
      ? `Got it — “${text}”. Typed questions aren't read by a computer here. Tap Choices to search with buttons, or Talk to a human.`
      : `Got it — “${text}”. Typed questions aren't read by a computer here. Tap Choices to search with buttons.`);
    setChoices(humanChoices);
    setOnPick(() => (pick: string) => { if (pick === 'Choices') enterPillMode({}, 0); else talkToHuman(); });
  };
  const openChat = () => {
    clearGreetingTimers();
    setOpen(true);
    setHasInteracted(true);
    setShowGreeting(false);
    if (msgs.length === 0) showEntry();
  };
  // CLOSE: header X sets open=false and the panel is conditionally
  // rendered, so it unmounts — it cannot linger as an overlay. FIX 5:
  // also clear any in-flight dematerialize timer/flag, so reopening
  // never resumes a fading animation.
  const closeChat = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    setDematerializing(false);
    setHasInteracted(true);
    setOpen(false);
  };

  // Marina's face: a low sun over two waves, the same shapes as the logo.
  // One drawing is used for the button, the greeting and the panel header.
  const faceSvg = (
    <svg viewBox="0 0 56 56" width="52" height="52" className="joyFaceSvg joyBob" role="img" aria-label="Marina, the search helper">
      <circle cx="28" cy="25" r="15" fill="#ffbf9b" stroke="#14505c" strokeWidth="1.8" />
      <g className="joyEyes">
        <circle cx="22.6" cy="23" r="2.2" fill="#14505c" />
        <circle cx="33.4" cy="23" r="2.2" fill="#14505c" />
      </g>
      <path d="M23 28.6Q28 32.8 33 28.6" fill="none" stroke="#14505c" strokeWidth="1.9" strokeLinecap="round" />
      <path d="M6 37q5.5-4.4 11 0t11 0 11 0 11 0v5q-5.5 4.4-11 0t-11 0-11 0-11 0z" fill="#14505c" />
      <path d="M12 46q4-3.4 8 0t8 0 8 0 8 0" fill="none" stroke="#4d99a3" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
  const robotFace = (withDisc: boolean) => withDisc ? (
    <span className="joyFaceDisc">{faceSvg}<span className="joyFaceDot" aria-hidden="true" /></span>
  ) : faceSvg;
  // FIX 6: preview only once something is picked.
  const hasCrit = Object.values(crit).some((v) => !!v);
  // FIX 1: floating button renders ONLY while the panel is closed, so it
  // can never sit visible underneath/behind the open panel. Closing
  // restores exactly one floating button.
  return (
    <>
      {!open && showGreeting && greetingReady && (
        <div className={`joyGreeting${greetingFading ? ' fading' : ''}`} role="complementary" aria-label="Marina greeting">
          <button className="joyGreetingClose" aria-label="Dismiss Marina greeting" onClick={() => { clearGreetingTimers(); setShowGreeting(false); }}>✕</button>
          <div className="joyGreetingHead">{robotFace(true)}<strong>I'm Marina</strong></div>
          <p>Tell me a city, a price and how many bedrooms. I'll open the matching homes in 55+ communities, or pass you to an agent.</p>
          <button className="joyGreetingCta" type="button" onClick={openChat}>Start a search</button>
        </div>
      )}
      {!open && (
        <button
          id="chatBtn"
          className={hasInteracted ? 'joyDrop' : 'joyDrop joyWiggle'}
          aria-label={`Chat with Marina — your ${BRAND.shortName} helper`}
          title="Hi, I'm Marina! Chat with me — I can help"
          onClick={openChat}
        >{robotFace(false)}<span className="joyDot" aria-hidden="true" /></button>
      )}
      {open && (
        <div id="chatPanel" role="dialog" aria-label="Chat with Marina">
          <header><span className="chatHeadId">{robotFace(true)} {`Marina · ${BRAND.shortName} Assistant`}</span><button id="chatClose" aria-label="Close chat" onClick={closeChat}>✕</button></header>
          {historyHidden && (
            <div className="joyHistoryBar"><span>Earlier chat hidden to make room for the pill search — it's still saved. </span>
              <button className="chip dark" onClick={() => setHistoryHidden(false)}>↩ Show chat history</button></div>
          )}
          <div id="chatLog" ref={logRef} className={pillMode ? 'joy-pill-rematerialize' : ''} aria-live="polite">
            {msgs.map((m, i) => {
              // FIX 2: only pre-pill messages dematerialize/hide; the
              // pill-branch question (i >= historyCut) always stays visible.
              const cls = pillMode && i < historyCut
                ? (dematerializing ? 'joy-dematerialize' : historyHidden ? 'joy-history-hidden' : '')
                : '';
              return <div key={i} className={`msg ${m.from} ${cls}`}>{m.text}</div>;
            })}
          </div>
          <div id="chatChoices">
            {choices.map((c) => {
              const pressed = c === 'New' ? crit.maxDom === '7' : (crit.features?.split(',').includes(c.toLowerCase()) || false);
              return <button key={c} className="quickPill" aria-pressed={pressed} onClick={() => onPick?.(c)}>{c}</button>;
            })}
            {pillMode && branchIdx < 5 && (
              <button className="quickPill dark" onClick={() => goSeeHomes()}>See homes →</button>
            )}
            {pillMode && branchIdx === 4 && portalEnabled && (
              <button className="quickPill" disabled={saveState.busy || saveState.savedFor === JSON.stringify({ ...EMPTY_SEARCH, ...crit })} onClick={saveThisSearch}>
                {saveState.savedFor === JSON.stringify({ ...EMPTY_SEARCH, ...crit }) ? 'Saved ✓' : registered === false ? 'Save this search to this browser' : 'Save this search'}
              </button>
            )}
            {pillMode && branchIdx === 4 && portalEnabled && registered === false && !saveState.msg && (
              <p className="subNote">You're not registered yet — saving keeps this search in My Portal on this browser.</p>
            )}
            {saveState.msg && pillMode && <p className="subNote" role="status">{saveState.msg}</p>}
            {urlPreview && pillMode && hasCrit && <p className="subNote joyUrlPreview">Your search link: <a href={urlPreview} onClick={(e) => { e.preventDefault(); goSeeHomes(); }}>{urlPreview}</a></p>}
          </div>
          <div className="joyControls">
            {pillMode && <button type="button" className="quickPill" onClick={goBack}>↩ Back</button>}
            <button type="button" className="quickPill" onClick={showEntry}>↻ Start over</button>
            {awaiting && <span className="subNote">Waiting for: {awaiting === 'zip' ? 'a ZIP code' : 'a price'}</span>}
          </div>
          <form className="joyTypedForm" onSubmit={sendTyped}>
            <label className="srOnly" htmlFor="joyTyped">Type here</label>
            <input id="joyTyped" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={awaiting === 'zip' ? 'Type a ZIP, e.g. 33469…' : awaiting === 'price' ? 'Type a price, e.g. 500000…' : 'Type here…'} aria-label="Type here" />
            <button type="submit" className="btn">Send</button>
          </form>
        </div>
      )}
    </>
  );
}
