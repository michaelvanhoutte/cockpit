import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useSnapshot } from '../api/useSnapshot';
import { Ring, useRect } from './marks';
import { PhoneMailCard } from './PhoneMailCard';
import {
  PHONE,
  PHONE_STEP_NAMES,
  showsOnlyItsInstruction,
  stepAfter,
  stepNumber,
  whereTheCardSits,
  type PhoneStepName,
} from './whatThePhoneTourAsks';
import {
  closesAtWelcome,
  forgetPosition,
  freshCtx,
  guestRemember,
  guestRemembers,
  keepPendingSettle,
  notice,
  pendingSettle,
  savePosition,
  savedPosition,
  startsByItself,
  type Ctx,
  type Look,
  type Screen,
} from './whatTheTourAsks';
import { CORE_GUIDE } from '@cockpit/shared';
import { forgetTourTrip, type TourBack } from './theStart';

/**
 * The first run on a phone ("Getting started on a phone: mail cannot be connected
 * there and nothing explains Capture or the Inbox…", issue 2193), reproducing the
 * approved proof of concept (branch `poc/tour-walkthrough`, `PhoneTour.tsx`): a
 * card at the foot of the screen that asks for one thing at a time and moves on
 * when it is done.
 *
 * **The same guide as the tour on a computer** (`Tour.tsx` chooses between them by
 * the room the page has): it starts only where the account has not settled the core
 * guide, finishing or skipping it settles it for every device, and its place
 * survives the trip out to Google's or Microsoft's sign-in. What each step asks is
 * `whatThePhoneTourAsks.ts`; this is the drawing and the clock that moves a waiting
 * step on.
 */

/** A phone's tour asks nothing of the page: its steps read the Workspace, and Settings is never part of them. */
const screenOf = (): Screen => ({ settingsOpen: false, groupShown: false, inInbox: () => false });

/**
 * Cockpit's Undo bar at the foot of the screen, which the card sits on top of and never over: the height it takes there, 0
 * where it is not showing. Told from the page's other status lines by being fixed to the screen and in its lower half.
 */
function undoBarHeight(): number {
  const bar = [...document.querySelectorAll('[role="status"]')].find((el) => {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.top > window.innerHeight / 2 && getComputedStyle(el).position === 'fixed';
  });
  return bar ? window.innerHeight - bar.getBoundingClientRect().top + 8 : 0;
}

export function PhoneTourWindow({
  workspaceId,
  account,
  guest,
  back,
  onBackTaken,
  replay,
  settle,
  onEnd,
}: {
  workspaceId: string;
  account: string;
  /** The shared guest account, whose tours are remembered in this browser and never settled on the server. */
  guest: boolean;
  /** How this tour's own trip out to a mail sign-in ended, where the browser has just come back from it. */
  back: TourBack | null;
  /** Told once `back` is read, so a window opened over again does not read it twice. */
  onBackTaken?: (() => void) | undefined;
  /** Offered again from ?: starts at Welcome whatever the account has settled. */
  replay: boolean;
  /** Sends the settle, and keeps its answer for the marker (`Tour.tsx`). */
  settle: (how: 'finished' | 'skipped') => void;
  /** The tour has ended on this mounting: the page drops this chunk. */
  onEnd: () => void;
}) {
  const { data } = useSnapshot(workspaceId);
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  // Where the tour is survives leaving the page: connecting mail goes to Google's or Microsoft's sign-in and back.
  const saved = useMemo(
    () => (replay ? null : savedPosition<PhoneStepName>(sessionStorage, account, workspaceId, Date.now(), PHONE_STEP_NAMES)),
    [account, workspaceId, replay],
  );
  const [running, setRunning] = useState(saved !== null || replay);
  const [step, setStep] = useState<PhoneStepName>(saved?.step ?? 'welcome');
  const replayed = useRef(saved?.replayed ?? replay);
  const ctx = useRef<Ctx>(saved?.ctx ?? freshCtx(Date.now()));
  /** This mounting has ended a tour: the settle is on its way, and whatever the copy says meanwhile starts nothing. */
  const ended = useRef(false);
  const [, setTick] = useState(0);
  const [celebrate, setCelebrate] = useState(false);
  const advancing = useRef(false);
  /** The moment of "done" before the next step: cleared when the tour ends or goes, so a stale step is never written. */
  const moving = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      // Both together: a timer cleared with its guard left up would never be set again (React runs a mount's cleanup and
      // effects twice in development).
      window.clearTimeout(moving.current);
      advancing.current = false;
    },
    [],
  );

  // Back from the trip out to a mail sign-in: connected is what the step waits for, and anything else says it did not connect.
  useEffect(() => {
    if (!back) return;
    if (back.outcome === 'connected') {
      ctx.current.mailConnector = back.connectorId;
      ctx.current.mailMark = back.choice;
      ctx.current.mailNotConnected = false;
      ctx.current.mailRefused = null;
    } else {
      ctx.current.mailNotConnected = true;
      ctx.current.mailRefused = back.because ?? null;
    }
    onBackTaken?.();
    // Only when a trip comes back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [back]);

  const begin = (again: boolean) => {
    ctx.current = freshCtx(Date.now());
    replayed.current = again;
    window.clearTimeout(moving.current);
    advancing.current = false;
    setStep('welcome');
    setRunning(true);
  };

  // A tour that starts by itself: where the account has not settled the core guide.
  const guides = data?.guides;
  useEffect(() => {
    if (running || ended.current || !data) return;
    if (
      startsByItself({
        guides,
        guest,
        rememberedHere: guestRemembers(localStorage),
        settlePending: pendingSettle(localStorage, account) !== null,
      })
    )
      begin(false);
    // begin only writes this component's own state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, data !== undefined, guides, guest]);

  // Another device settled it while this one was still at Welcome: nothing to walk.
  useEffect(() => {
    if (!running || !closesAtWelcome({ step, replayed: replayed.current, guides })) return;
    ended.current = true;
    setRunning(false);
    forgetPosition(sessionStorage, account);
    onEnd();
    // onEnd and account are fixed for a mounting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, step, guides]);

  const current = running ? PHONE[stepNumber(step)]! : null;

  useEffect(() => {
    if (!running) {
      forgetPosition(sessionStorage, account);
      return;
    }
    savePosition(sessionStorage, account, workspaceId, { step, replayed: replayed.current, ctx: ctx.current });
  });

  // A tour's baseline is what was there when it started.
  useEffect(() => {
    if (!data || !running || step !== 'welcome') return;
    ctx.current.baseItems = new Set(data.items.map((item) => item.id));
    ctx.current.basePanels = new Set(data.panels.map((panel) => panel.id));
  }, [running, step, data]);

  // Each step opens on its own page, and its clock starts there.
  useEffect(() => {
    ctx.current.since = Date.now();
    const page = current?.page?.(workspaceId);
    if (page && path !== page) void navigate({ to: page });
    // Only when the step changes: going elsewhere mid-step is the person's to do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, running]);

  // A clock: steps that wait on time, and the Undo bar coming and going, redraw the card.
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 500);
    return () => window.clearInterval(id);
  }, [running]);

  // Notices what the person made, and moves on by itself once they have done the step. Every render, since what it reads is
  // the page as well as the copy; the guards below keep it from moving twice.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!data || !current) return;
    const now = Date.now();
    const screen = screenOf();
    // Always as on Capture's step: a second note written is the person's own, never the one the tour is about.
    notice(data, ctx.current, 'capture', now, screen);
    if (!current.done || advancing.current) return;
    if (current.done({ ctx: ctx.current, snap: data, now, screen })) {
      // A moment of "done" before the next step, so the person sees it counted.
      advancing.current = true;
      setCelebrate(true);
      moving.current = window.setTimeout(() => {
        setCelebrate(false);
        advancing.current = false;
        setStep((from) => stepAfter(from, { ctx: ctx.current, snap: data, now: Date.now(), screen: screenOf() }));
      }, 900);
    }
  });

  const look = (): Look => ({ ctx: ctx.current, snap: data, now: Date.now(), screen: screenOf() });
  const selector = current ? current.at(look()) : null;
  const rect = useRect(selector);
  // Brings what a step points at into view when the step opens.
  useEffect(() => {
    if (!selector) return;
    const id = window.setTimeout(() => document.querySelector(selector)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
    return () => window.clearTimeout(id);
  }, [selector]);

  // Typing: the keyboard takes the lower half of the screen, so the card shrinks to its instruction at the top.
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    const check = () => {
      const el = document.activeElement;
      setFocused(el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text'));
    };
    const afterwards = () => void window.setTimeout(check, 0);
    document.addEventListener('focusin', check);
    document.addEventListener('focusout', afterwards);
    return () => {
      document.removeEventListener('focusin', check);
      document.removeEventListener('focusout', afterwards);
    };
  }, []);
  const typing = showsOnlyItsInstruction({ focused, at: selector, typed: document.querySelector('textarea')?.value ?? '' });

  // A finger on the screen: the row slides and shows Cockpit's own File… or Dismiss under it, which the mark would cover.
  const [touching, setTouching] = useState(false);
  useEffect(() => {
    const down = (event: PointerEvent) => event.pointerType === 'touch' && setTouching(true);
    const up = () => setTouching(false);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
    };
  }, []);

  if (!current) return null;
  // A window open over the page (Settings, an item, the file sheet) is what you are looking at.
  if (document.querySelector('[role="dialog"]') !== null) return null;

  /** Finishing or skipping settles the guide for every device. The guest settles nothing on the server. */
  const end = (how: 'finished' | 'skipped') => {
    if (guest) guestRemember(localStorage, how);
    else if (!data?.guides?.some((guide) => guide.name === CORE_GUIDE)) {
      // Kept on the device before it is sent, for a send that fails offline (the page resends it, `Tour.tsx`).
      keepPendingSettle(localStorage, account, { how, at: new Date().toISOString() });
      settle(how);
    }
    window.clearTimeout(moving.current);
    advancing.current = false;
    setCelebrate(false);
    ended.current = true;
    setRunning(false);
    setStep('welcome');
    forgetPosition(sessionStorage, account);
    forgetTourTrip(sessionStorage);
    onEnd();
  };
  const go = (to: PhoneStepName) => setStep(to);
  const last = step === PHONE_STEP_NAMES[PHONE_STEP_NAMES.length - 1];
  const now = look();
  const action = current.action?.(now) ?? null;
  // The tour opens on what it is for and closes on where it left you, neither counted as a step.
  const counted = PHONE.length - 2;
  const number = stepNumber(step);
  const centred = !selector;
  const undoBar = undoBarHeight();
  const atTop =
    whereTheCardSits({ pointsAtTop: rect ? rect.top : null, pointsAtHeight: rect?.height ?? 0, typing, viewport: window.innerHeight }) === 'top';

  return (
    <>
      <style>{`
        @keyframes tour-phone-up { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: none; } }
        @keyframes tour-breathe { 0%, 100% { border-color: var(--color-accent-soft); } 50% { border-color: color-mix(in srgb, var(--color-accent-soft) 35%, transparent); } }
        @keyframes tour-shimmer { from { background-position: -200% 0; } to { background-position: 200% 0; } }
        @keyframes tour-tick { 0% { transform: scale(.4); opacity: 0; } 60% { transform: scale(1.15); opacity: 1; } 100% { transform: scale(1); } }
      `}</style>
      {rect && !typing && !touching && <Ring rect={rect} />}
      {centred && <div aria-hidden className="fixed inset-0 bg-scrim/40" style={{ zIndex: 29 }} />}
      <div
        key={step}
        role="region"
        aria-live="polite"
        aria-label={current.title}
        className="fixed rounded-2xl bg-surface text-[15px] text-ink"
        style={{
          left: 12,
          right: 12,
          ...(atTop
            ? { top: 'calc(var(--edge-top, 0px) + 8px)' }
            : { bottom: undoBar > 0 ? undoBar : 'calc(var(--edge-bottom, 0px) + 12px)' }),
          zIndex: 30,
          border: '1px solid color-mix(in srgb, var(--color-accent) 55%, transparent)',
          boxShadow:
            '0 18px 50px -12px color-mix(in srgb, black 60%, transparent), 0 0 0 4px color-mix(in srgb, var(--color-accent) 18%, transparent), 0 0 40px -8px color-mix(in srgb, var(--color-accent) 70%, transparent)',
          animation: 'tour-phone-up .28s cubic-bezier(.2,.9,.3,1.2) backwards',
        }}
      >
        <div
          className={`flex items-center gap-3 rounded-t-2xl px-4 text-white ${typing ? 'py-2' : 'py-3'}`}
          style={{ background: 'linear-gradient(135deg, var(--color-accent) 0%, var(--color-accent-deep) 60%, color-mix(in srgb, var(--color-accent) 55%, black) 100%)' }}
        >
          <span
            aria-hidden
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/15 text-lg"
            style={celebrate ? { animation: 'tour-tick .45s ease-out both' } : undefined}
          >
            {celebrate ? '✓' : current.icon}
          </span>
          <div className="min-w-0 flex-1">
            <strong className="block text-base leading-tight">{celebrate ? 'Nice, that’s it' : current.title}</strong>
            {!typing && number >= 1 && number <= counted && (
              <span className="mt-1.5 flex gap-1" aria-label={`Step ${number} of ${counted}`}>
                {Array.from({ length: counted }, (_, i) => (
                  <span
                    key={i}
                    className="h-1.5 rounded-full"
                    style={{ width: i + 1 === number ? 18 : 6, background: i + 1 <= number ? 'white' : 'color-mix(in srgb, white 30%, transparent)' }}
                  />
                ))}
              </span>
            )}
          </div>
          {!last && (
            <button type="button" className="self-start text-xs text-white/80" onClick={() => end('skipped')}>
              Skip
            </button>
          )}
        </div>
        <div className={typing ? 'px-4 pt-2 pb-3' : 'px-4 pt-3 pb-4'}>
          {!typing && <p className="mb-3 whitespace-pre-line leading-relaxed">{current.body(now)}</p>}
          {action && !celebrate && (
            <p
              className={`rounded-lg px-3 py-2 font-semibold ${typing ? '' : 'mb-3'}`}
              style={{ background: 'color-mix(in srgb, var(--color-accent) 16%, transparent)', borderLeft: '3px solid var(--color-accent)' }}
            >
              <span className="text-accent-deep">Your turn: </span>
              {action}
            </p>
          )}
          {current.done && !action && !current.form && !celebrate && (
            <div
              aria-hidden
              className="mb-3 h-1.5 rounded-full"
              style={{
                background:
                  'linear-gradient(90deg, transparent, var(--color-accent-soft), transparent) 0 0 / 200% 100%, color-mix(in srgb, var(--color-accent) 15%, transparent)',
                animation: 'tour-shimmer 1.4s linear infinite',
              }}
            />
          )}
          {current.form && !celebrate && (
            <PhoneMailCard
              workspaceId={workspaceId}
              guest={guest}
              notConnected={ctx.current.mailNotConnected}
              refused={ctx.current.mailRefused}
              onConnecting={() => {
                ctx.current.mailNotConnected = false;
                ctx.current.mailRefused = null;
                // Saved now, since the page leaves before it is drawn again: a try given up with Back is not told the old refusal.
                savePosition(sessionStorage, account, workspaceId, { step, replayed: replayed.current, ctx: ctx.current });
              }}
              onCarryOn={(connectorId, follows) => {
                // A trip given up with Back is over: a connect Settings starts later comes back to Settings.
                forgetTourTrip(sessionStorage);
                // Found connected, and said Next to: the next card speaks of that connection.
                if (connectorId) {
                  ctx.current.mailConnector = connectorId;
                  ctx.current.mailMark = follows;
                } else ctx.current.skipMail = true;
                go(stepAfter(step, look()));
              }}
            />
          )}
          {!current.done && (
            <button
              type="button"
              className="w-full rounded-xl bg-accent py-3 font-semibold text-white shadow-md"
              onClick={() => (last ? end('finished') : go(stepAfter(step, look())))}
            >
              {last ? 'Let’s go' : number === 0 ? 'Show me →' : 'Next →'}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
